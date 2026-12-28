const AuditLog = require("../models/AuditLog");

const SLOW_REQUEST_THRESHOLD_MS = 300;

const auditLogger = (req, res, next) => {
  const start = Date.now();

  res.on("finish", async () => {
    try {
      // Ignore browser favicon
      if (req.originalUrl === "/favicon.ico") return;

      // Ignore preflight requests
      if (req.method === "OPTIONS") return;

      const responseTime = Date.now() - start;

      if (responseTime > SLOW_REQUEST_THRESHOLD_MS) {
        console.warn(
          `[SLOW API] ${req.method} ${req.originalUrl} ${res.statusCode} - ${responseTime}ms`,
        );
      } else {
        console.log(
          `${req.method} ${req.originalUrl} ${res.statusCode} - ${responseTime}ms`,
        );
      }

      // Skip DB audit writes on read-only GET/HEAD requests to reduce write IOPS
      if (req.method === "GET" || req.method === "HEAD") return;

      // Ignore Audit Log APIs (when you create them later)
      if (req.originalUrl.startsWith("/api/audit-log")) return;

      await AuditLog.create({
        userId: req.user?._id || null,

        empId: req.user?.empId || null,

        name: req.user
          ? `${req.user.firstName} ${req.user.lastName}`
          : "Anonymous",

        role: req.user?.role || "Guest",

        action: `${req.method} ${req.originalUrl}`,

        method: req.method,

        endpoint: req.originalUrl,

        statusCode: res.statusCode,

        success: res.statusCode >= 200 && res.statusCode < 400,

        ipAddress: req.ip,

        userAgent: req.get("User-Agent"),

        responseTime,
      });
    } catch (err) {
      console.error("Audit Log Error:", err.message);
    }
  });

  next();
};

module.exports = auditLogger;