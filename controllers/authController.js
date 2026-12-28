const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");

const User = require("../models/User");
const Faculty = require("../models/Faculty");

const sendMail = require("../utils/sendMail");
const generateToken = require("../utils/generateToken");
const renderTemplate = require("../utils/renderTemplate");
const ALLOWED_DEVICES = require("../utils/allowedDevices");

exports.loginv1 = async (req, res) => {
  const { email, password, deviceId } = req.body;

  try {
    const user = await User.findOne({ email });

    // ❌ USER NOT FOUND
    if (!user) {
      return res.status(401).json({ message: "User Not Found" });
    }
    if (!user.hasAccess) {
      return res.status(403).json({
        message: "Access denied. Contact HR.",
      });
    }
    if (["admin", "hr"].includes(user.role)) {
      if (!deviceId) {
        return res.status(400).json({ message: "Device ID is required for Admin/HR" });
      }

      if (!ALLOWED_DEVICES.includes(deviceId)) {
        return res.status(403).json({
          message: "Login denied from this device. Contact Admin to register device.",
        });
      }
    }

    const isMatch = await bcrypt.compare(password, user.password);

    // ❌ WRONG PASSWORD
    if (!isMatch) {
      return res.status(401).json({ message: "Invalid credentials" });
    }

    res.json({
      _id: user._id,
      firstName: user.firstName,
      lastName: user.lastName,
      email: user.email,
      department: user.department,
      role: user.role,
      isFirstTimeLogin: user.isFirstTimeLogin,
      facultyId: user.facultyId,
      hasAccess: user.hasAccess,
      token: generateToken(user),
    });
  } catch (error) {
    console.error("Login error:", error);
    res.status(500).json({ message: "Server error" });
  }
};

exports.login = async (req, res) => {
  const { email, password, deviceId } = req.body;

  try {
    const user = await User.findOne({ email })
      .select("_id email password role hasAccess")
      .lean();

    // ❌ USER NOT FOUND
    if (!user) {
      return res.status(401).json({ message: "User Not Found" });
    }
    if (!user.hasAccess) {
      return res.status(403).json({
        message: "Access denied. Contact HR.",
      });
    }
    

    const isMatch = await bcrypt.compare(password, user.password);

    // ❌ WRONG PASSWORD
    if (!isMatch) {
      return res.status(401).json({ message: "Invalid credentials" });
    }

    if (["admin", "hr"].includes(user.role)) {
      if (!deviceId) {
        return res.status(400).json({ message: "Device ID is required for Admin/HR" });
      }

      if (!ALLOWED_DEVICES.includes(deviceId)) {
        return res.status(403).json({
          message: "Unauthorized Device. Please Contact your HR/Admin to register your device.",
        });
      }
    }

    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    const loginOtpExpiry = new Date(Date.now() + 5 * 60 * 1000);

    await User.updateOne(
      { _id: user._id },
      { $set: { loginOtp: otp, loginOtpExpiry } },
    );

    await sendMail(
      user.email,
      "Login OTP",
      `<h3>Your Login OTP</h3>
       <p>${otp}</p>
       <p>Valid for 5 minutes.</p>`,
    );

    return res.json({
      otpRequired: true,
      email: user.email,
      message: "OTP sent successfully",
    });
  } catch (error) {
    console.error("Login error:", error);
    res.status(500).json({ message: "Server error" });
  }
};

exports.verifyLoginOtp = async (req, res) => {
  try {
    const { email, otp } = req.body;

    const user = await User.findOne({ email })
      .select(
        "_id firstName lastName email phone department role isFirstTimeLogin facultyId hasAccess loginOtp loginOtpExpiry",
      )
      .lean();

    if (!user) {
      return res.status(404).json({
        message: "User not found",
      });
    }

    if (
      user.loginOtp !== otp ||
      !user.loginOtpExpiry ||
      user.loginOtpExpiry < new Date()
    ) {
      return res.status(400).json({
        message: "Invalid or expired OTP",
      });
    }

    await User.updateOne(
      { _id: user._id },
      { $unset: { loginOtp: 1, loginOtpExpiry: 1 } },
    );

    res.json({
      _id: user._id,
      firstName: user.firstName,
      lastName: user.lastName,
      email: user.email,
      phone: user.phone,
      department: user.department,
      role: user.role,
      isFirstTimeLogin: user.isFirstTimeLogin,
      facultyId: user.facultyId,
      hasAccess: user.hasAccess,
      token: generateToken(user),
    });
  } catch (error) {
    return res.status(500).json({
      message: error.message,
    });
  }
};

exports.forgotPassword = async (req, res) => {
  try {
    const { email } = req.body;
    const user = await User.findOne({ email })
      .select("_id firstName lastName email")
      .lean();
    if (!user)
      return res.status(404).json({ message: "User not found for this email" });

    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    const resetOtpExpiry = Date.now() + 10 * 60 * 1000;

    await User.updateOne(
      { _id: user._id },
      { $set: { resetOtp: otp, resetOtpExpiry } },
    );

    const htmlContent = renderTemplate("forgotPassword", {
      name: `${user.firstName} ${user.lastName}`,
      email: user.email,
      otp,
      frontendUrl: process.env.FRONTEND_URL,
    });

    await sendMail(email, "Password Reset OTP - SECE HRMS Portal", htmlContent);

    res.json({ message: "Otp sent to mail" });
  } catch (error) {
    res.status(500).json({ messgae: error.message });
  }
};

exports.resetPassword = async (req, res) => {
  try {
    const { email, otp, newPassword } = req.body;
    const user = await User.findOne({ email })
      .select("_id resetOtp resetOtpExpiry")
      .lean();
    if (!user)
      return res.status(404).json({ message: "User not found for this email" });
    if (
      !user.resetOtp ||
      user.resetOtp != otp ||
      user.resetOtpExpiry < Date.now()
    ) {
      return res.status(404).json({ message: "Invalid or expired otp" });
    }
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(newPassword, salt);

    await User.updateOne(
      { _id: user._id },
      {
        $set: { password: hashedPassword },
        $unset: { resetOtp: 1, resetOtpExpiry: 1 },
      },
    );

    res.json({ message: "Password changed sucessfully" });
  } catch (error) {
    res.status(500).json({ message: error.mesaage });
  }
};

exports.changePassword = async (req, res) => {
  try {
    const { email, newPassword } = req.body;
    const user = await User.findOne({ email }).select("_id").lean();
    if (!user) {
      return res.status(404).json({ message: "User not found for this email" });
    }
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(newPassword, salt);

    await User.updateOne(
      { _id: user._id },
      { $set: { password: hashedPassword } },
    );

    res.json({ mesaage: "Password changed sucessfully" });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.getProfile = async (req, res) => {
  try {
    const user = await User.findById(req.user.id)
      .select("-password")
      .populate({
        path: "facultyId",
        select: "-documents -identityDetails -bankDetails",
        populate: {
          path: "shiftId",
        },
      })
      .lean();

    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    res.json(user);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.firstLoginComplete = async (req, res) => {
  try {
    const result = await User.updateOne(
      { _id: req.user.id },
      { $set: { isFirstTimeLogin: false } },
    );

    if (result.matchedCount === 0) {
      return res.status(404).json({
        message: "User not found",
      });
    }

    res.status(200).json({
      message: "First login completed",
    });
  } catch (error) {
    res.status(500).json({
      message: error.message,
    });
  }
};

exports.createUser = async (req, res) => {
  try {
    const { firstName, lastName, email, phone, password, department, role } =
      req.body;

    if (!firstName || !email || !password || !role || !department) {
      return res.status(400).json({
        success: false,
        message: "First Name, Email, Password and Role are required",
      });
    }

    const existingUser = await User.findOne({
      email: email.toLowerCase(),
    })
      .select("_id")
      .lean();

    if (existingUser) {
      return res.status(400).json({
        success: false,
        message: "User already exists",
      });
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    const user = await User.create({
      firstName,
      lastName,
      email: email.toLowerCase(),
      phone,
      password: hashedPassword,
      department,
      role,
      isActive: true,
    });

    return res.status(201).json({
      success: true,
      message: `${role} created successfully`,
      data: {
        _id: user._id,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
        phone: user.phone,
        department: user.department,
        role: user.role,
      },
    });
  } catch (error) {
    console.error("Create User Error:", error);

    return res.status(500).json({
      success: false,
      message: error.message || "Failed to create user",
    });
  }
};

exports.verifyPassword = async (req, res) => {
  try {
    const { password } = req.body;

    const user = await User.findById(req.user.id)
      .select("password")
      .lean();

    if (!user) {
      return res.status(404).json({
        message: "User not found",
      });
    }

    const isMatch = await bcrypt.compare(password, user.password);

    if (!isMatch) {
      return res.status(400).json({
        success: false,
        message: "Incorrect password",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Password verified",
    });
  } catch (error) {
    return res.status(500).json({
      message: error.message,
    });
  }
};
