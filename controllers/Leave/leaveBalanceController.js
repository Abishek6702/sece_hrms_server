const LeaveBalance = require("../../models/Leave/leaveBalance");
const Faculty = require("../../models/Faculty");
const User = require("../../models/User");
const LeaveType = require("../../models/Leave/leaveType");
const resetLeaveBalances = require("../../services/resetLeaveBalances");
const resetSemesterLeaveBalances = require("../../services/resetSemesterLeaveBalances");

const BALANCE_FACULTY_SELECT =
  "salutation empId firstName lastName department designation";
const BALANCE_LEAVE_TYPE_SELECT = "leaveName leaveCategory";

const parsePagination = (query = {}) => {
  const hasPagination =
    query.page !== undefined || query.limit !== undefined;
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 20));
  return { hasPagination, page, limit, skip: (page - 1) * limit };
};

exports.getLeaveBalances = async (req, res) => {
  try {
    const { academicYear, facultyId } = req.query;
    const { hasPagination, page, limit, skip } = parsePagination(req.query);
    const filter = {};
    if (academicYear) filter.academicYear = academicYear;
    if (facultyId) filter.facultyId = facultyId;

    const baseQuery = LeaveBalance.find(filter)
      .populate("facultyId", BALANCE_FACULTY_SELECT)
      .populate("leaveTypeId", BALANCE_LEAVE_TYPE_SELECT)
      .sort({ createdAt: -1 })
      .lean();

    if (!hasPagination) {
      const balances = await baseQuery;
      return res.status(200).json({
        success: true,
        count: balances.length,
        balances,
      });
    }

    const [balances, totalCount] = await Promise.all([
      baseQuery.skip(skip).limit(limit),
      LeaveBalance.countDocuments(filter),
    ]);
    const totalPages = Math.ceil(totalCount / limit);

    res.status(200).json({
      success: true,
      count: balances.length,
      balances,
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

exports.getFacultyLeaveBalances = async (req, res) => {
  try {
    const { facultyId } = req.params;
    const filter = { facultyId };
    if (req.query.academicYear) {
      filter.academicYear = req.query.academicYear;
    }

    const balances = await LeaveBalance.find(filter)
      .populate("facultyId", BALANCE_FACULTY_SELECT)
      .populate("leaveTypeId", BALANCE_LEAVE_TYPE_SELECT)
      .sort({ createdAt: -1 })
      .lean();

    res.status(200).json({
      success: true,
      count: balances.length,
      balances,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

exports.getMyLeaveBalances = async (req, res) => {
  try {
    if (!req.user || !req.user.facultyId) {
      return res.status(404).json({
        success: false,
        message: "Faculty not found",
      });
    }

    const balances = await LeaveBalance.find({
      facultyId: req.user.facultyId,
    })
      .populate("facultyId", BALANCE_FACULTY_SELECT)
      .populate("leaveTypeId", BALANCE_LEAVE_TYPE_SELECT)
      .sort({ createdAt: -1 })
      .lean();

    res.status(200).json({
      success: true,
      count: balances.length,
      balances,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

exports.resetAcademicYear = async (req, res) => {
  try {
    await resetLeaveBalances();

    res.status(200).json({
      success: true,
      message: "Academic year balances generated successfully",
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

exports.resetSemester = async (req, res) => {
  try {
    await resetSemesterLeaveBalances();

    res.status(200).json({
      success: true,
      message: "Semester leave balances reset successfully",
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

exports.getMyLeaveDashboard = async (req, res) => {
  try {
    if (!req.user || !req.user.facultyId) {
      return res.status(404).json({
        success: false,
        message: "Faculty not found",
      });
    }

    const balances = await LeaveBalance.find({
      facultyId: req.user.facultyId,
    })
      .select("leaveTypeId remainingDays usedDays")
      .populate("leaveTypeId", "leaveName")
      .lean();

    const leaveBalances = balances.map((balance) => ({
      leaveType: balance.leaveTypeId?.leaveName,
      available: balance.remainingDays,
      used: balance.usedDays,
    }));

    res.status(200).json({
      success: true,
      leaveBalances,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

exports.updateLeaveBalance = async (req, res) => {
  try {
    const { id } = req.params;

    const { allocatedDays, usedDays, remainingDays } = req.body;

    const leaveBalance = await LeaveBalance.findById(id);

    if (!leaveBalance) {
      return res.status(404).json({
        success: false,
        message: "Leave balance not found",
      });
    }

    const updates = { allocatedDays, usedDays, remainingDays };
    for (const [field, value] of Object.entries(updates)) {
      if (
        value !== undefined &&
        (typeof value !== "number" || !Number.isFinite(value) || value < 0)
      ) {
        return res.status(400).json({
          success: false,
          message: `${field} must be a non-negative number`,
        });
      }
    }

    const nextAllocatedDays = allocatedDays ?? leaveBalance.allocatedDays;
    const nextUsedDays = usedDays ?? leaveBalance.usedDays;
    const nextRemainingDays = nextAllocatedDays - nextUsedDays;

    if (nextRemainingDays < 0) {
      return res.status(400).json({
        success: false,
        message: "Allocated days cannot be less than used days",
      });
    }

    if (remainingDays !== undefined && remainingDays !== nextRemainingDays) {
      return res.status(400).json({
        success: false,
        message: "Remaining days must equal allocated days minus used days",
      });
    }

    if (allocatedDays !== undefined || usedDays !== undefined) {
      leaveBalance.allocatedDays = nextAllocatedDays;
      leaveBalance.usedDays = nextUsedDays;
      leaveBalance.remainingDays = nextRemainingDays;
    }

    await leaveBalance.save();

    res.status(200).json({
      success: true,
      message: "Leave balance updated successfully",
      leaveBalance,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

/**
 * GET /api/leave-balance/faculty-leave-report
 * Returns all active faculty with their LOP and Casual Leave used & balance.
 * Optional query: ?academicYear=2025-2026
 */
exports.getFacultyLeaveReport = async (req, res) => {
  try {
    const { academicYear } = req.query;
    const { hasPagination, page, limit, skip } = parsePagination(req.query);

    // Pre-query LOP & Casual Leave IDs so MongoDB only scans matching leaveTypeIds
    const targetLeaveTypes = await LeaveType.find({
      leaveName: { $in: ["LOP", "Casual Leave"] },
    })
      .select("_id")
      .lean();
    const targetLeaveTypeIds = targetLeaveTypes.map((lt) => lt._id);

    if (targetLeaveTypeIds.length === 0) {
      return res.status(200).json({
        success: true,
        count: 0,
        report: [],
      });
    }

    // Build leave-balance query filter
    const balanceFilter = {
      leaveTypeId: { $in: targetLeaveTypeIds },
    };
    if (academicYear) {
      balanceFilter.academicYear = academicYear;
    }

    const balances = await LeaveBalance.find(balanceFilter)
      .populate({
        path: "facultyId",
        select: "empId firstName lastName punchId isActive",
        match: { isActive: true },
      })
      .populate({
        path: "leaveTypeId",
        select: "leaveName",
      })
      .lean();

    // Filter out records where facultyId was inactive/null
    const filtered = balances.filter((b) => b.facultyId && b.leaveTypeId);

    // Group by faculty
    const reportMap = {};
    for (const bal of filtered) {
      const fId = String(bal.facultyId._id);
      if (!reportMap[fId]) {
        reportMap[fId] = {
          facultyId: fId,
          empId: bal.facultyId.empId,
          name: `${bal.facultyId.firstName} ${bal.facultyId.lastName}`,
          punchId: bal.facultyId.punchId || null,
          leaveDetails: [],
        };
      }
      reportMap[fId].leaveDetails.push({
        leaveTypeId: String(bal.leaveTypeId._id),
        leaveTypeName: bal.leaveTypeId.leaveName,
        academicYear: bal.academicYear,
        allocatedDays: bal.allocatedDays,
        usedDays: bal.usedDays,
        remainingDays: bal.remainingDays,
      });
    }

    const allReport = Object.values(reportMap);
    const totalCount = allReport.length;
    const report = hasPagination
      ? allReport.slice(skip, skip + limit)
      : allReport;

    const responsePayload = {
      success: true,
      count: report.length,
      report,
    };

    if (hasPagination) {
      const totalPages = Math.ceil(totalCount / limit);
      responsePayload.pagination = {
        totalCount,
        totalPages,
        currentPage: page,
        limit,
        hasNextPage: page < totalPages,
        hasPrevPage: page > 1,
      };
    }

    return res.status(200).json(responsePayload);
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};
