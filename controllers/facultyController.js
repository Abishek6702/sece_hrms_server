const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");

const Faculty = require("../models/Faculty");
const User = require("../models/User");
const Attendance = require("../models/attendance");
const Shift = require("../models/shift");
const generateEmployeeId = require("../utils/empIdGenerator");
const cloudinary = require("cloudinary").v2;

const sendMail = require("../utils/sendMail");
const renderTemplate = require("../utils/renderTemplate");

const createLeaveBalances = require("../services/createLeaveBalances");
const {
  createPermissionBalanceForFaculty,
} = require("../services/permissionBalanceService");
const generatePunchId = require("../utils/generatePunchId");

const REPORTING_TO_SELECT =
  "salutation firstName lastName email phone designation department";

const CELEBRATIONS_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
let celebrationsCache = { dateKey: null, expiresAt: 0, payload: null };

const buildFacultyFilter = (query = {}) => {
  const filter = {};
  if (query.department) filter.department = query.department;
  if (query.employeeCategory) filter.employeeCategory = query.employeeCategory;
  if (query.isActive !== undefined) {
    filter.isActive = query.isActive === "true" || query.isActive === true;
  }
  if (query.search) {
    const q = String(query.search).trim();
    if (q) {
      filter.$or = [
        { empId: { $regex: q, $options: "i" } },
        { firstName: { $regex: q, $options: "i" } },
        { lastName: { $regex: q, $options: "i" } },
        { email: { $regex: q, $options: "i" } },
      ];
    }
  }
  return filter;
};

const parsePagination = (query = {}) => {
  const hasPagination =
    query.page !== undefined || query.limit !== undefined;
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 20));
  return { hasPagination, page, limit, skip: (page - 1) * limit };
};

// ================= IMPORT EXCEL =================
const XLSX = require("xlsx");

const parseDate = (value) => {
  if (!value) return null;

  if (value instanceof Date) {
    return value;
  }

  // Excel sometimes stores dates as numbers
  if (typeof value === "number") {
    const excelDate = XLSX.SSF.parse_date_code(value);

    return new Date(excelDate.y, excelDate.m - 1, excelDate.d);
  }

  if (typeof value === "string") {
    const str = value.trim();

    let parts;

    if (str.includes("/")) {
      parts = str.split("/");
    } else if (str.includes("-")) {
      parts = str.split("-");
    } else if (str.includes(".")) {
      parts = str.split(".");
    }

    if (parts && parts.length === 3) {
      const [day, month, year] = parts.map(Number);

      return new Date(year, month - 1, day);
    }
  }

  return null;
};
exports.importExcelFaculty = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ message: "No file uploaded" });
    }

    // 👉 read excel buffer
    const workbook = XLSX.readFile(req.file.path);

    const sheetName = workbook.SheetNames[0];
    const sheet = workbook.Sheets[sheetName];

    // 👉 convert to JSON
    const faculties = XLSX.utils.sheet_to_json(sheet, {
      raw: false,
      defval: "",
    });

    if (!Array.isArray(faculties)) {
      return res.status(400).json({ message: "Invalid Excel format" });
    }

    const created = [];
    const failed = [];

    // Pre-load shifts, existing faculty identifiers, and referenced managers to avoid N+1 queries
    const allShifts = await Shift.find().select("_id shiftName").lean();
    const shiftMap = new Map(allShifts.map((s) => [s.shiftName, s]));

    const existingFaculties = await Faculty.find()
      .select("empId email organizationEmail phone")
      .lean();
    const existingEmpIds = new Set(existingFaculties.map((f) => f.empId).filter(Boolean));
    const existingEmails = new Set(
      existingFaculties.map((f) => f.email?.toLowerCase()).filter(Boolean),
    );
    const existingOrgEmails = new Set(
      existingFaculties.map((f) => f.organizationEmail?.toLowerCase()).filter(Boolean),
    );
    const existingPhones = new Set(existingFaculties.map((f) => f.phone).filter(Boolean));

    const managerIds = [
      ...new Set(
        faculties
          .map((d) => d.reportingTo)
          .filter((id) => id && mongoose.Types.ObjectId.isValid(id)),
      ),
    ];
    const managers = managerIds.length
      ? await Faculty.find({ _id: { $in: managerIds } })
          .select("_id empId firstName lastName")
          .lean()
      : [];
    const managerMap = new Map(managers.map((m) => [m._id.toString(), m]));

    for (let data of faculties) {
      const shift = shiftMap.get(data.shiftName);

      if (!shift) {
        failed.push({
          empId: data.empId,
          name: `${data.firstName} ${data.lastName}`,
          reason: `Shift not found: ${data.shiftName}`,
        });

        continue;
      }

      let reportingTo = undefined;

      if (data.reportingTo) {
        const manager = managerMap.get(String(data.reportingTo));

        if (!manager) {
          failed.push({
            empId: data.empId,
            name: `${data.firstName} ${data.lastName}`,
            reason: "Reporting manager not found",
          });

          continue;
        }

        reportingTo = {
          facultyId: manager._id,
          empId: manager.empId,
          name: `${manager.firstName} ${manager.lastName}`,
        };
      }
      // map column names (IMPORTANT)
      const facultyData = {
        empId: data.empId,
        salutation: data.salutation,
        firstName: data.firstName,
        lastName: data.lastName,

        email: data.email,
        organizationEmail: data.organizationEmail,

        phone: data.phone,

        gender: data.gender,
        community: data.community,
        caste: data.caste,

        dob: parseDate(data.dob),
        doj: parseDate(data.doj),

        department: data.department,
        originalDepartment: data.originalDepartment,

        designation: data.designation,

        jobTitle: data.jobTitle,

        employeeCategory: data.employeeCategory,

        workType: data.workType,

        timeType: data.timeType,

        shiftId: shift._id,

        // punchId: data.punchId,

        punchId: data.punchId || (await generatePunchId()),

        employmentStatus: data.employmentStatus ?? true,
        reportingTo,
      };

      const exists =
        existingEmpIds.has(facultyData.empId) ||
        existingEmails.has(facultyData.email?.toLowerCase()) ||
        existingOrgEmails.has(facultyData.organizationEmail?.toLowerCase()) ||
        existingPhones.has(facultyData.phone);

      if (exists) {
        failed.push({
          empId: data.empId,
          name: `${data.firstName} ${data.lastName}`,
          reason: "Faculty already exists",
        });

        continue;
      }

      const faculty = await Faculty.create(facultyData);
      existingEmpIds.add(faculty.empId);
      if (faculty.email) existingEmails.add(faculty.email.toLowerCase());
      if (faculty.organizationEmail) existingOrgEmails.add(faculty.organizationEmail.toLowerCase());
      if (faculty.phone) existingPhones.add(faculty.phone);

      await Promise.all([
        createLeaveBalances(faculty._id),
        createPermissionBalanceForFaculty(faculty._id),
      ]);

      const password = "Sece@123";
      const hashed = await bcrypt.hash(password, 10);

      await User.create({
        firstName: faculty.firstName,
        lastName: faculty.lastName,

        email: faculty.organizationEmail,

        phone: faculty.phone,

        department: faculty.department,

        password: hashed,

        facultyId: faculty._id,

        role: data.role?.toLowerCase() || "faculty",

        isFirstTimeLogin: true,
      });
      if (
        faculty.employeeCategory !== "Driver" &&
        faculty.employeeCategory !== "Housekeeping"
      ) {
        // const html = renderTemplate("welcomeFaculty", {
        //   name: `${faculty.firstName} ${faculty.lastName}`,
        //   empId: faculty.empId,
        //   email: faculty.organizationEmail,
        //   password: "Sece@123",
        //   role: data.role?.toLowerCase() || "faculty",
        // });
        // sendMail(faculty.organizationEmail, "Welcome to SECE HRMS", html).catch(
        //   console.error,
        // );
      }

      created.push(faculty);
    }

    res.status(201).json({
      message: "Excel imported successfully",
      createdCount: created.length,
      failedCount: failed.length,
      failed,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: err.message });
  }
};
// ================= ADD SINGLE =================
exports.addIndividualFaculty = async (req, res) => {
  try {
    // Use provided values if available, otherwise generate new ones
    const empId =
      req.body.empId ||
      (await generateEmployeeId(
        req.body.employeeCategory,
        req.body.department,
        req.body.role,
      ));

    const punchId = req.body.punchId || (await generatePunchId());

    const faculty = await Faculty.create({
      ...req.body,
      empId,
      punchId,
    });

    await Promise.all([
      createLeaveBalances(faculty._id),
      createPermissionBalanceForFaculty(faculty._id),
    ]);

    const hashedPassword = await bcrypt.hash("Sece@123", 10);

    await User.create({
      firstName: faculty.firstName,
      lastName: faculty.lastName,
      email: faculty.organizationEmail,
      phone: faculty.phone,
      department: faculty.department,

      password: hashedPassword,

      facultyId: faculty._id,

      role: req.body.role || "faculty",

      isFirstTimeLogin: true,
    });
    if (
      faculty.employeeCategory !== "Driver" &&
      faculty.employeeCategory !== "Housekeeping"
    ) {
      // const html = renderTemplate("welcomeFaculty", {
      //   name: `${faculty.firstName} ${faculty.lastName}`,
      //   empId: faculty.empId,
      //   email: faculty.organizationEmail,
      //   password: "Sece@123",
      //   role: req.body.role?.toLowerCase() || "faculty",
      // });
      // sendMail(faculty.organizationEmail, "Welcome to SECE HRMS", html).catch(
      //   console.error,
      // );
    }

    res.status(201).json({
      success: true,
      message: "Faculty created successfully",
      defaultPassword: "Sece@123",
      faculty,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

// ================= GET ALL =================
exports.getFaculties = async (req, res) => {
  try {
    const filter = buildFacultyFilter(req.query);
    const { hasPagination, page, limit, skip } = parsePagination(req.query);

    const baseQuery = Faculty.find(filter)
      .populate("shiftId")
      .populate("reportingTo.facultyId", REPORTING_TO_SELECT)
      .select("-documents -identityDetails -bankDetails")
      .sort({ createdAt: -1 })
      .lean();

    if (!hasPagination) {
      const faculties = await baseQuery;
      return res.status(200).json(faculties);
    }

    const [faculties, totalCount] = await Promise.all([
      baseQuery.skip(skip).limit(limit),
      Faculty.countDocuments(filter),
    ]);
    const totalPages = Math.ceil(totalCount / limit);

    return res.status(200).json({
      success: true,
      data: faculties,
      pagination: {
        totalCount,
        totalPages,
        currentPage: page,
        limit,
        hasNextPage: page < totalPages,
        hasPrevPage: page > 1,
      },
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};
exports.getFacultiesAdminView = async (req, res) => {
  try {
    const filter = buildFacultyFilter(req.query);
    const { hasPagination, page, limit, skip } = parsePagination(req.query);

    const baseQuery = Faculty.find(filter)
      .populate("shiftId")
      .populate("reportingTo.facultyId", REPORTING_TO_SELECT)
      .sort({ createdAt: -1 })
      .lean();

    if (!hasPagination) {
      const faculties = await baseQuery;
      return res.status(200).json(faculties);
    }

    const [faculties, totalCount] = await Promise.all([
      baseQuery.skip(skip).limit(limit),
      Faculty.countDocuments(filter),
    ]);
    const totalPages = Math.ceil(totalCount / limit);

    return res.status(200).json({
      success: true,
      data: faculties,
      pagination: {
        totalCount,
        totalPages,
        currentPage: page,
        limit,
        hasNextPage: page < totalPages,
        hasPrevPage: page > 1,
      },
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// ================= GET ONE =================
exports.getFacultyId = async (req, res) => {
  try {
    const { id } = req.params;

    const faculty = await Faculty.findById(id)
      .select("-documents -identityDetails -bankDetails")
      .populate("shiftId")
      .populate("reportingTo.facultyId", REPORTING_TO_SELECT)
      .lean();

    if (!faculty) {
      return res.status(404).json({ message: "Faculty not found" });
    }

    res.status(200).json(faculty);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// ================= GET Admin =================

exports.getAdminFacultyId = async (req, res) => {
  try {
    const { id } = req.params;

    const faculty = await Faculty.findById(id)
      .populate("shiftId")
      .populate("reportingTo.facultyId", REPORTING_TO_SELECT)
      .lean();

    if (!faculty) {
      return res.status(404).json({ message: "Faculty not found" });
    }

    res.status(200).json(faculty);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// ================= EDIT =================
exports.editFaculty = async (req, res) => {
  try {
    const { id } = req.params;
    const data = req.body;

    const faculty = await Faculty.findByIdAndUpdate(id, data, {
      new: true,
      runValidators: true,
    }).lean();

    if (!faculty) {
      return res.status(404).json({ message: "Faculty not found" });
    }

    // update user also (name/email sync)
    await User.findOneAndUpdate(
      { facultyId: id },
      {
        firstName: faculty.firstName,
        lastName: faculty.lastName,
        email: faculty.organizationEmail,
        phone: faculty.phone,
        department: faculty.department,
      },
    ).lean();

    celebrationsCache = { dateKey: null, expiresAt: 0, payload: null };

    res.status(200).json({
      message: "Faculty updated successfully",
      data: faculty,
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// ================= REQUEST SECURE DATA =================
// Verify password, send OTP to faculty email
exports.requestSecureData = async (req, res) => {
  try {
    const { id } = req.params; // faculty ID
    const { password } = req.body;

    // Find the user linked to this faculty
    const user = await User.findOne({ facultyId: id })
      .select("_id email password")
      .lean();
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    // Verify password (user.password is hashed)
    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return res.status(401).json({ message: "Invalid password" });
    }

    // Generate OTP (valid 5 minutes)
    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    const loginOtpExpiry = new Date(Date.now() + 5 * 60 * 1000);
    await User.updateOne(
      { _id: user._id },
      { $set: { loginOtp: otp, loginOtpExpiry } },
    );

    // Send OTP via email
    await sendMail(
      user.email,
      "Login OTP",
      `<h3>Your Login OTP</h3>
       <p>${otp}</p>
       <p>Valid for 5 minutes.</p>`,
    ).catch(console.error);

    return res.status(200).json({ message: "OTP sent to registered email" });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: err.message });
  }
};

// ================= VERIFY SECURE DATA =================
// Validate OTP and return sensitive data
exports.verifySecureData = async (req, res) => {
  try {
    const { id } = req.params; // faculty ID
    const { otp } = req.body;

    const user = await User.findOne({ facultyId: id })
      .select("_id loginOtp loginOtpExpiry")
      .lean();
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    // Validate OTP
    if (
      !user.loginOtp ||
      user.loginOtp !== otp ||
      !user.loginOtpExpiry ||
      user.loginOtpExpiry < new Date()
    ) {
      return res.status(400).json({ message: "Invalid or expired OTP" });
    }

    // OTP is valid – clear it and fetch secure faculty fields in parallel
    const [, faculty] = await Promise.all([
      User.updateOne(
        { _id: user._id },
        { $unset: { loginOtp: 1, loginOtpExpiry: 1 } },
      ),
      Faculty.findById(id)
        .select("identityDetails bankDetails documents")
        .lean(),
    ]);

    if (!faculty) {
      return res.status(404).json({ message: "Faculty not found" });
    }

    return res.status(200).json({
      identityDetails: faculty.identityDetails,
      bankDetails: faculty.bankDetails,
      documents: faculty.documents,
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: err.message });
  }
};

exports.deleteFaculty = async (req, res) => {
  try {
    const { id } = req.params;

    const faculty = await Faculty.findByIdAndDelete(id);

    if (!faculty) {
      return res.status(404).json({ message: "Faculty not found" });
    }

    // delete linked user
    await User.findOneAndDelete({ facultyId: id });

    res.status(200).json({
      message: "Faculty and login deleted successfully",
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.resignFaculty = async (req, res) => {
  try {
    const { id } = req.params;
    const { reason, date } = req.body;
    const resignationDate = date ? new Date(date) : new Date();
    const faculty = await Faculty.findByIdAndUpdate(
      id,
      { isActive: false, resignationReason: reason, resignationDate },
      { new: true },
    ).lean();
    if (!faculty) {
      return res.status(404).json({ message: "Faculty not found" });
    }
    await User.updateOne({ facultyId: id }, { $set: { hasAccess: false } });
    celebrationsCache = { dateKey: null, expiresAt: 0, payload: null };
    res.status(200).json({ message: "Faculty resignation processed", faculty });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.uploadProfileImage = async (req, res) => {
  try {
    const { id } = req.params;

    const faculty = await Faculty.findById(id);
    if (!faculty) {
      return res.status(404).json({ message: "Faculty not found" });
    }

    if (!req.file) {
      return res.status(400).json({ message: "No file uploaded" });
    }

    if (faculty.profileImage?.publicId) {
      await cloudinary.uploader.destroy(faculty.profileImage.publicId);
    }

    faculty.profileImage = {
      url: req.file.path,
      publicId: req.file.filename,
    };

    await faculty.save();

    res.status(200).json({
      message: "Profile image uploaded successfully",
      data: faculty.profileImage,
    });
  } catch (err) {
    console.error("Upload error:", err);
    res.status(500).json({ message: "Server error" });
  }
};

exports.deleteProfileImage = async (req, res) => {
  try {
    const { id } = req.params;

    const faculty = await Faculty.findById(id);
    if (!faculty) {
      return res.status(404).json({ message: "Faculty not found" });
    }

    if (!faculty.profileImage?.publicId) {
      return res.status(400).json({ message: "No image to delete" });
    }

    await cloudinary.uploader.destroy(faculty.profileImage.publicId);

    faculty.profileImage = null;
    await faculty.save();

    res.status(200).json({
      message: "Profile image deleted successfully",
    });
  } catch (err) {
    console.error("Delete error:", err);
    res.status(500).json({ message: "Server error" });
  }
};

exports.uploadDocuments = async (req, res) => {
  try {
    const { id } = req.params;

    if (!req.files || Object.keys(req.files).length === 0) {
      return res.status(400).json({
        message: "No files uploaded",
      });
    }

    const faculty = await Faculty.findById(id);

    if (!faculty) {
      return res.status(404).json({
        message: "Faculty not found",
      });
    }

    // Single documents
    const singleFields = [
      "sslcMarkSheet",
      "hscMarkSheet",
      "ugDegreeCertificate",
      "pgDegreeCertificate",
      "phdDegreeCertificate",
      "panCard",
      "aadharCard",
    ];

    const destroyPromises = [];
    for (const field of singleFields) {
      if (req.files[field]?.length) {
        if (faculty.documents[field]?.publicId) {
          destroyPromises.push(
            cloudinary.uploader.destroy(faculty.documents[field].publicId),
          );
        }

        faculty.documents[field] = {
          url: req.files[field][0].path,
          publicId: req.files[field][0].filename,
        };
      }
    }
    if (destroyPromises.length) {
      await Promise.all(destroyPromises);
    }

    // Multiple documents
    const multiFields = [
      "experienceCertificates",
      "relievingLetters",
      "otherDocuments",
    ];

    for (const field of multiFields) {
      if (req.files[field]?.length) {
        const uploadedDocs = req.files[field].map((file) => ({
          url: file.path,
          publicId: file.filename,
        }));

        faculty.documents[field].push(...uploadedDocs);
      }
    }

    await faculty.save();

    res.status(200).json({
      success: true,
      message: "Documents uploaded successfully",
      documents: faculty.documents,
    });
  } catch (error) {
    res.status(500).json({
      message: error.message,
    });
  }
};

exports.deleteDocument = async (req, res) => {
  try {
    const { id } = req.params;
    const { documentType, publicId } = req.body;

    const faculty = await Faculty.findById(id);

    if (!faculty) {
      return res.status(404).json({
        message: "Faculty not found",
      });
    }

    const singleFields = [
      "sslcMarkSheet",
      "hscMarkSheet",
      "ugDegreeCertificate",
      "pgDegreeCertificate",
      "phdDegreeCertificate",
      "panCard",
      "aadharCard",
    ];

    if (singleFields.includes(documentType)) {
      const doc = faculty.documents[documentType];

      if (!doc) {
        return res.status(404).json({
          message: "Document not found",
        });
      }

      await cloudinary.uploader.destroy(doc.publicId);

      faculty.documents[documentType] = null;
    } else {
      if (!faculty.documents[documentType]) {
        return res.status(400).json({
          message: "Invalid document type",
        });
      }

      await cloudinary.uploader.destroy(publicId);

      faculty.documents[documentType] = faculty.documents[documentType].filter(
        (doc) => doc.publicId !== publicId,
      );
    }

    await faculty.save();

    res.status(200).json({
      success: true,
      message: "Document deleted successfully",
    });
  } catch (error) {
    res.status(500).json({
      message: error.message,
    });
  }
};

exports.searchFaculty = async (req, res) => {
  try {
    const { q = "" } = req.query;

    const faculties = await Faculty.find({
      $and: [
        {
          $or: [{ isActive: true }, { isActive: { $exists: false } }],
        },
        {
          $or: [
            { firstName: { $regex: q, $options: "i" } },
            { lastName: { $regex: q, $options: "i" } },
            { empId: { $regex: q, $options: "i" } },
            {
              $expr: {
                $regexMatch: {
                  input: { $concat: ["$firstName", " ", "$lastName"] },
                  regex: q,
                  options: "i",
                },
              },
            },
          ],
        },
      ],
    })
      .select(
        "_id empId firstName lastName designation department profileImage",
      )
      .limit(10)
      .lean();

    const result = faculties.map((faculty) => ({
      facultyId: faculty._id,
      empId: faculty.empId,
      firstName: faculty.firstName,
      lastName: faculty.lastName,
      name: `${faculty.firstName} ${faculty.lastName}`,
      designation: faculty.designation,
      department: faculty.department,
      profileImage: faculty.profileImage?.url || null,
    }));

    res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

exports.bulkUpdateReportingManager = async (req, res) => {
  try {
    const { department, facultyId, empId, name } = req.body;

    if (!department || !facultyId || !empId || !name) {
      return res.status(400).json({
        success: false,
        message: "department, facultyId, empId and name are required",
      });
    }

    const result = await Faculty.updateMany(
      {
        department,
        _id: { $ne: facultyId }, // don't update manager himself
      },
      {
        $set: {
          reportingTo: {
            facultyId,
            empId,
            name,
          },
        },
      },
    );

    res.status(200).json({
      success: true,
      message: `Updated ${result.modifiedCount} faculty members`,
      modifiedCount: result.modifiedCount,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

exports.searchFacultyForAvailability = async (req, res) => {
  try {
    const { q = "" } = req.query;

    const faculties = await Faculty.find({
      $and: [
        {
          $or: [{ isActive: true }, { isActive: { $exists: false } }],
        },
        {
          $or: [
            { firstName: { $regex: q, $options: "i" } },
            { lastName: { $regex: q, $options: "i" } },
            { empId: { $regex: q, $options: "i" } },
            {
              $expr: {
                $regexMatch: {
                  input: { $concat: ["$firstName", " ", "$lastName"] },
                  regex: q,
                  options: "i",
                },
              },
            },
          ],
        },
      ],
    })
      .select(
        "_id empId salutation firstName lastName organizationEmail phone designation department profileImage",
      )
      .limit(10)
      .lean();

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);

    const facultyIds = faculties.map((faculty) => faculty._id);

    const punchedFacultyIds = facultyIds.length
      ? await Attendance.find({
          facultyId: { $in: facultyIds },
          attendanceDate: {
            $gte: today,
            $lt: tomorrow,
          },
          inTime: { $ne: null },
        }).distinct("facultyId")
      : [];

    const punchedSet = new Set(punchedFacultyIds.map((id) => id.toString()));

    const result = faculties.map((faculty) => ({
      facultyId: faculty._id,
      empId: faculty.empId,
      salutation: faculty.salutation,
      firstName: faculty.firstName,
      lastName: faculty.lastName,
      email: faculty.organizationEmail,
      phone: faculty.phone,
      designation: faculty.designation,
      department: faculty.department,
      profileImage: faculty.profileImage?.url || null,
      hasPunchedToday: punchedSet.has(faculty._id.toString()),
      punchedToday: punchedSet.has(faculty._id.toString()),
    }));

    res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

const formatLocalDate = (date) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");

  return `${year}-${month}-${day}`;
};

const getMatchingDateWithinNext7Days = (baseDate, startDate, endDate) => {
  if (!baseDate || Number.isNaN(new Date(baseDate).getTime())) {
    return null;
  }

  const month = baseDate.getMonth();
  const day = baseDate.getDate();

  const cursor = new Date(startDate);

  // 7 days total: today + next 6 days
  for (let i = 0; i < 7; i += 1) {
    const candidate = new Date(cursor);

    candidate.setDate(cursor.getDate() + i);
    candidate.setHours(0, 0, 0, 0);

    if (candidate < startDate || candidate > endDate) {
      continue;
    }

    // Check month and day only
    if (candidate.getMonth() === month && candidate.getDate() === day) {
      return candidate;
    }
  }

  return null;
};

exports.getUpcomingCelebrations = async (req, res) => {
  try {

    const today = new Date();

    today.setHours(0, 0, 0, 0);

    const todayKey = formatLocalDate(today);
    if (
      celebrationsCache.payload &&
      celebrationsCache.dateKey === todayKey &&
      Date.now() < celebrationsCache.expiresAt
    ) {
      return res.status(200).json(celebrationsCache.payload);
    }

    const endDate = new Date(today);

    endDate.setDate(endDate.getDate() + 6);

    endDate.setHours(23, 59, 59, 999);

  
    const faculties = await Faculty.find({
      $or: [{ isActive: true }, { isActive: { $exists: false } }],
    })
      .select(
        "_id empId salutation firstName lastName department designation employeeCategory profileImage dob doj",
      )
      .lean();

    const celebrations = [];

   
    for (const faculty of faculties) {
      if (!faculty) continue;

      
      const birthdayDate = faculty.dob ? new Date(faculty.dob) : null;

     
      const dojDate = faculty.doj ? new Date(faculty.doj) : null;

     
      if (birthdayDate && !Number.isNaN(birthdayDate.getTime())) {
        const birthdayNextDate = getMatchingDateWithinNext7Days(
          birthdayDate,
          today,
          endDate,
        );

        if (birthdayNextDate) {
          const age =
            birthdayNextDate.getFullYear() - birthdayDate.getFullYear();

          celebrations.push({
            type: "Birthday",

            salutation: faculty.salutation,

            firstName: faculty.firstName,

            lastName: faculty.lastName,

            department: faculty.department,

            profileImage: faculty.profileImage?.url || null,

          
            date: formatLocalDate(birthdayNextDate),
          });
        }
      }

    
      if (dojDate && !Number.isNaN(dojDate.getTime())) {
        const anniversaryNextDate = getMatchingDateWithinNext7Days(
          dojDate,
          today,
          endDate,
        );

        if (anniversaryNextDate) {
          const yearsOfService =
            anniversaryNextDate.getFullYear() - dojDate.getFullYear();

          celebrations.push({
            type: "Work Anniversary",

            salutation: faculty.salutation,

            firstName: faculty.firstName,

            lastName: faculty.lastName,

            department: faculty.department,

            profileImage: faculty.profileImage?.url || null,

          
            date: formatLocalDate(anniversaryNextDate),
          });
        }
      }
    }

  
    celebrations.sort((a, b) => new Date(a.date) - new Date(b.date));

    const payload = {
      success: true,
      count: celebrations.length,
      data: celebrations,
    };

    celebrationsCache = {
      dateKey: todayKey,
      expiresAt: Date.now() + CELEBRATIONS_CACHE_TTL_MS,
      payload,
    };

    return res.status(200).json(payload);
  } catch (error) {
    console.error("Error getting upcoming celebrations:", error);

    return res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};
