const Faculty = require("../models/Faculty");
const Attendance = require("../models/attendance");

// HOD: get team members in their department with today's presence
exports.getMyTeam = async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ success: false, message: "Unauthorized" });
    if (req.user.role !== "hod") return res.status(403).json({ success: false, message: "Forbidden" });

    const dept = req.user.department;
    const faculties = await Faculty.find({ department: dept })
      .select("firstName lastName empId designation employeeCategory profileImage")
      .lean();

    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const end = new Date();
    end.setHours(23, 59, 59, 999);

    const facultyIds = faculties.map((f) => f._id);
    const attendances = facultyIds.length
      ? await Attendance.find({
          facultyId: { $in: facultyIds },
          attendanceDate: { $gte: start, $lte: end },
        })
          .select("facultyId status createdAt")
          .sort({ createdAt: -1 })
          .lean()
      : [];

    const attendanceByFaculty = new Map();
    for (const att of attendances) {
      const fId = att.facultyId.toString();
      if (!attendanceByFaculty.has(fId)) {
        attendanceByFaculty.set(fId, att.status);
      }
    }

    const results = faculties.map((f) => ({
      id: f._id,
      name: `${f.firstName} ${f.lastName}`,
      empId: f.empId,
      designation: f.designation,
      type: f.employeeCategory,
      presence: attendanceByFaculty.get(f._id.toString()) || "Not Marked",
      profileImage: f.profileImage || null,
    }));

    return res.json({ success: true, data: results });
  } catch (error) {
    console.error("getMyTeam error:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
};
