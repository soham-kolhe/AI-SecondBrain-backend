const express = require("express");
const { getProactiveReview, trackPerformance, getWeakTopics, getReminders, trackFlashcardPerformance } = require("../controllers/analyticsController");
const authenticate = require("../middlewares/authMiddleware");
const guestSession = require("../middlewares/guestSession");

const router = express.Router();

router.get("/proactive-review", authenticate, guestSession, getProactiveReview);
router.get("/due-reviews", authenticate, guestSession, getProactiveReview);
router.post("/track-performance", authenticate, guestSession, trackPerformance);
router.post("/track-flashcard", authenticate, guestSession, trackFlashcardPerformance);
router.get("/weak-topics", authenticate, guestSession, getWeakTopics);
router.get("/reminders", authenticate, guestSession, getReminders);

module.exports = router;
