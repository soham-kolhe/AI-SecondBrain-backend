const express = require("express");
const multer = require("multer");
const fs = require("fs");
const { getFiles, ingestFile, deleteFile, viewFile, getFileText, getFileAiNotes } = require("../controllers/fileController");
const authenticate = require("../middlewares/authMiddleware");
const guestSession = require("../middlewares/guestSession");
const { ingestLimiter } = require("../middlewares/rateLimiter");

const router = express.Router();

const uploadDir = process.env.UPLOAD_DIR || "uploads/";
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

const upload = multer({
  dest: uploadDir,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB max
  fileFilter: (req, file, cb) => {
    if (file.mimetype === 'application/pdf') {
      cb(null, true);
    } else {
      cb(new Error('Only PDF files are allowed'), false);
    }
  },
});

router.get("/files", authenticate, guestSession, getFiles);
router.post("/ingest", ingestLimiter, authenticate, guestSession, upload.single("pdf"), ingestFile);
router.delete("/files/:id/:name", authenticate, guestSession, deleteFile);
router.get("/files/view/:name", authenticate, guestSession, viewFile);
router.get("/files/text/:name", authenticate, guestSession, getFileText);
router.get("/files/ai-notes/:name", authenticate, guestSession, getFileAiNotes);

module.exports = router;
