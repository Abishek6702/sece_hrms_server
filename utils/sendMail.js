const nodemailer = require("nodemailer");

// Reuse a pooled SMTP transporter across requests to avoid repeated TCP/TLS handshakes
let transporter = null;

const getTransporter = () => {
  if (!transporter) {
    transporter = nodemailer.createTransport({
      service: "gmail",
      pool: true,
      maxConnections: 5,
      maxMessages: 100,
      auth: {
        user: process.env.EMAIL_USER,
        pass: process.env.EMAIL_PASS,
      },
    });
  }
  return transporter;
};

const sendMail = async (to, subject, html) => {
  const mailOptions = {
    from: process.env.EMAIL_USER,
    to,
    subject,
    html,
  };

  try {
    await getTransporter().sendMail(mailOptions);
  } catch (error) {
    console.error("Error sending email:", error);
    throw error; // ✅
  }
};

module.exports = sendMail;
