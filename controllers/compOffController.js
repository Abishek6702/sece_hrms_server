const CompOffRequest = require("../models/CompOffRequest");
const Faculty = require("../models/Faculty");
const User = require("../models/User");
const LeaveBalance = require("../models/Leave/leaveBalance");
const LeaveType = require("../models/Leave/leaveType");
const getCurrentAcademicYear = require("../utils/getCurrentAcademicYear");

const COMP_OFF_FACULTY_SELECT =
  "salutation empId firstName lastName department designation";

const parsePagination = (query = {}) => {
  const hasPagination =
    query.page !== undefined || query.limit !== undefined;
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 20));
  return { hasPagination, page, limit, skip: (page - 1) * limit };
};

const formatCompOffPendingStep = (request) => {
  const approvalHistory = Array.isArray(request.approvalHistory)
    ? [...request.approvalHistory]
    : [];

  if (
    request.status === "Pending" &&
    request.currentApprovalLevel !== "completed"
  ) {
    approvalHistory.push({
      role: request.currentApprovalLevel,
      action: "Pending",
      remarks: `Waiting for ${request.currentApprovalLevel} approval`,
      actionDate: null,
    });
  }

  return {
    ...request,
    approvalHistory,
  };
};

exports.createCompOffRequest = async (req, res) => {
  try {
    const user = req.user;

    const faculty = await Faculty.findById(user.facultyId)
      .select("_id department reportingTo")
      .lean();

    if (!faculty) {
      return res.status(404).json({
        success: false,
        message: "Faculty not found",
      });
    }

    let currentApprovalLevel = "hod";

    if (user.role === "hod") {
      currentApprovalLevel = "principal";
    }

    if (user.role?.toLowerCase().includes("dean")) {
      currentApprovalLevel = "principal";
    }

    if (faculty.department?.toLowerCase() === "hr") {
      currentApprovalLevel = "principal";
    }

    // If the faculty reports directly to the principal, skip HOD level
    if (
      currentApprovalLevel === "hod" &&
      faculty.reportingTo?.facultyId
    ) {
      const reportingUser = await User.findOne({
        facultyId: faculty.reportingTo.facultyId,
      })
        .select("role")
        .lean();
      if (reportingUser?.role === "principal") {
        currentApprovalLevel = "principal";
      }
    }

    const { workedFromDate, workedToDate, compOffDays, reason } = req.body;

    if (new Date(workedFromDate) > new Date(workedToDate)) {
      return res.status(400).json({
        success: false,
        message: "Invalid worked date range",
      });
    }
    const supportingDocuments =
      req.files?.map((file) => ({
        url: file.path,
        publicId: file.filename,
      })) || [];
    const request = await CompOffRequest.create({
      facultyId: faculty._id,

      workedFromDate,

      workedToDate,

      compOffDays,

      reason,
      supportingDocuments,
      currentApprovalLevel,
      approvalHistory: [
        {
          role: user.role,
          approvedBy: req.user.id,
          action: "Submitted",
          remarks: "Comp Off Requested",
        },
      ],
    });

    res.status(201).json({
      success: true,
      message: "Comp Off request created successfully",
      request,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

exports.getMyCompOffRequests = async (req, res) => {
  try {
    const filter = { facultyId: req.user.facultyId };
    const { hasPagination, page, limit, skip } = parsePagination(req.query);

    const baseQuery = CompOffRequest.find(filter)
      .sort({ createdAt: -1 })
      .lean();

    if (!hasPagination) {
      const requests = await baseQuery;
      const formattedRequests = requests.map(formatCompOffPendingStep);
      return res.status(200).json({
        success: true,
        count: formattedRequests.length,
        requests: formattedRequests,
      });
    }

    const [requests, totalCount] = await Promise.all([
      baseQuery.skip(skip).limit(limit),
      CompOffRequest.countDocuments(filter),
    ]);
    const formattedRequests = requests.map(formatCompOffPendingStep);
    const totalPages = Math.ceil(totalCount / limit);

    res.status(200).json({
      success: true,
      count: formattedRequests.length,
      requests: formattedRequests,
      pagination: {
        totalCount,
        totalPages,
        currentPage: page,
        limit,
        hasNextPage: page < totalPages,
        hasPrevPage: page > 1,
      },
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

exports.getCompOffRequests = async (req, res) => {
  try {
    const { department, currentApprovalLevel, status } = req.query;
    const { hasPagination, page, limit, skip } = parsePagination(req.query);

    const filter = {};

    if (currentApprovalLevel) {
      filter.currentApprovalLevel = currentApprovalLevel;
    }

    if (status) {
      filter.status = status;
    }

    if (department) {
      const deptFaculties = await Faculty.find({ department })
        .select("_id")
        .lean();
      if (deptFaculties.length === 0) {
        return res.status(200).json({
          success: true,
          count: 0,
          formattedRequests: [],
          ...(hasPagination
            ? {
                pagination: {
                  totalCount: 0,
                  totalPages: 0,
                  currentPage: page,
                  limit,
                  hasNextPage: false,
                  hasPrevPage: false,
                },
              }
            : {}),
        });
      }
      filter.facultyId = { $in: deptFaculties.map((f) => f._id) };
    }

    const baseQuery = CompOffRequest.find(filter)
      .populate("facultyId", COMP_OFF_FACULTY_SELECT)
      .sort({ createdAt: -1 })
      .lean();

    if (!hasPagination) {
      const requests = await baseQuery;
      const formattedRequests = requests.map(formatCompOffPendingStep);
      return res.status(200).json({
        success: true,
        count: formattedRequests.length,
        formattedRequests,
      });
    }

    const [requests, totalCount] = await Promise.all([
      baseQuery.skip(skip).limit(limit),
      CompOffRequest.countDocuments(filter),
    ]);
    const formattedRequests = requests.map(formatCompOffPendingStep);
    const totalPages = Math.ceil(totalCount / limit);

    res.status(200).json({
      success: true,
      count: formattedRequests.length,
      formattedRequests,
      pagination: {
        totalCount,
        totalPages,
        currentPage: page,
        limit,
        hasNextPage: page < totalPages,
        hasPrevPage: page > 1,
      },
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

exports.getCompOffRequestById = async (req, res) => {
  try {
    const request = await CompOffRequest.findById(req.params.id)
      .populate("facultyId", COMP_OFF_FACULTY_SELECT)
      .populate("approvalHistory.approvedBy", "firstName lastName role")
      .lean();

    if (!request) {
      return res.status(404).json({
        success: false,
        message: "Request not found",
      });
    }

    res.status(200).json({
      success: true,
      request,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

exports.approveCompOff = async (req, res) => {
  try {
    const request = await CompOffRequest.findById(req.params.id);

    if (!request) {
      return res.status(404).json({
        success: false,
        message: "Request not found",
      });
    }

    if (request.status !== "Pending") {
      return res.status(400).json({
        success: false,
        message: "Request already processed",
      });
    }

    const role = req.user.role;

    if (request.currentApprovalLevel === "hod" && role === "hod") {
      request.approvalStatus.hodStatus = "Approved";

      request.approvalHistory.push({
        role: "hod",
        approvedBy: req.user.id,
        action: "Approved",
      });

      request.currentApprovalLevel = "principal";

      await request.save();

      return res.status(200).json({
        success: true,
        message: "Approved by HOD",
      });
    }

    if (request.currentApprovalLevel === "principal" && role === "principal") {
      const compOffLeave = await LeaveType.findOne({
        leaveName: "Comp Off",
      })
        .select("_id")
        .lean();

      if (!compOffLeave) {
        return res.status(404).json({
          success: false,
          message: "Comp Off leave type not found",
        });
      }

      const academicYear = getCurrentAcademicYear();

      const balance = await LeaveBalance.findOne({
        facultyId: request.facultyId,
        leaveTypeId: compOffLeave._id,
        academicYear,
      });

      if (!balance) {
        return res.status(404).json({
          success: false,
          message: "Comp Off balance not found",
        });
      }

      balance.allocatedDays += request.compOffDays;

      balance.remainingDays += request.compOffDays;

      await balance.save();

      request.status = "Approved";

      request.currentApprovalLevel = "completed";

      request.approvalStatus.principalStatus = "Approved";

      request.approvalHistory.push({
        role: "principal",
        approvedBy: req.user.id,
        action: "Approved",
      });

      await request.save();

      return res.status(200).json({
        success: true,
        message: "Comp Off approved and credited",
      });
    }

    return res.status(403).json({
      success: false,
      message: "Not authorized",
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

exports.rejectCompOff = async (req, res) => {
  try {
    const { reason } = req.body;

    const request = await CompOffRequest.findById(req.params.id);

    if (!request) {
      return res.status(404).json({
        success: false,
        message: "Request not found",
      });
    }

    if (!reason?.trim()) {
      return res.status(400).json({
        success: false,
        message: "Rejection reason is required",
      });
    }

    if (!["hod", "principal"].includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        message: "Not authorized",
      });
    }

    if (request.status !== "Pending") {
      return res.status(400).json({
        success: false,
        message: "Request already processed",
      });
    }

    request.status = "Rejected";
    request.currentApprovalLevel = "completed";

    request.approvalHistory.push({
      role: req.user.role,
      approvedBy: req.user.id,
      action: "Rejected",
      remarks: reason,
    });

    if (req.user.role === "hod") {
      request.approvalStatus.hodStatus = "Rejected";
    }

    if (req.user.role === "principal") {
      request.approvalStatus.principalStatus = "Rejected";
    }

    await request.save();

    res.status(200).json({
      success: true,
      message: "Request rejected successfully",
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

exports.withdrawCompOff = async (req, res) => {
  try {
    const request = await CompOffRequest.findById(req.params.id)
      .select("facultyId status approvalStatus")
      .lean();

    if (!request) {
      return res.status(404).json({
        success: false,
        message: "Request not found",
      });
    }

    if (request.facultyId.toString() !== req.user.facultyId.toString()) {
      return res.status(403).json({
        success: false,
        message: "Not authorized",
      });
    }

    if (request.status !== "Pending") {
      return res.status(400).json({
        success: false,
        message: "Only pending requests can be withdrawn",
      });
    }

    // Cannot withdraw if HOD has already approved (request moved to principal after HOD sign-off)
    if (request.approvalStatus?.hodStatus === "Approved") {
      return res.status(400).json({
        success: false,
        message: "Cannot withdraw after HOD approval",
      });
    }

    await CompOffRequest.deleteOne({ _id: request._id });

    res.status(200).json({
      success: true,
      message: "Comp Off request withdrawn successfully",
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

exports.revokeHodApproval = async (req, res) => {
  try {
    const request = await CompOffRequest.findById(req.params.id);

    if (!request) {
      return res.status(404).json({
        success: false,
        message: "Request not found",
      });
    }

    if (req.user.role !== "hod") {
      return res.status(403).json({
        success: false,
        message: "Only HOD can revoke approval",
      });
    }

    if (request.status !== "Pending") {
      return res.status(400).json({
        success: false,
        message: "Request already processed",
      });
    }

    if (request.currentApprovalLevel !== "principal") {
      return res.status(400).json({
        success: false,
        message: "Only requests pending at principal can be revoked",
      });
    }

    request.currentApprovalLevel = "hod";
    request.approvalStatus.hodStatus = "Pending";

    request.approvalHistory.push({
      role: "hod",
      approvedBy: req.user.id,
      action: "Rejected",
      remarks: "HOD approval revoked",
    });

    await request.save();

    res.status(200).json({
      success: true,
      message: "HOD approval revoked successfully",
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};
