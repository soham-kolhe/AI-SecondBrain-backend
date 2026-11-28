const express = require("express");
const { getSessions, getSession, saveSession, askChat, renameSession, deleteSession, shareSession, getCommands, exportAnkiFlashcards, shareFlashcardDeck } = require("../controllers/chatController");
const authenticate = require("../middlewares/authMiddleware");
const guestSession = require("../middlewares/guestSession");
const { askLimiter } = require("../middlewares/rateLimiter");

const router = express.Router();

router.get("/chat/commands", getCommands);
router.get("/chat/sessions", authenticate, guestSession, getSessions);
router.get("/chat/session/:id", authenticate, guestSession, getSession);
router.post("/chat/session", authenticate, guestSession, saveSession);
router.patch("/chat/session/:id/rename", authenticate, guestSession, renameSession);
router.delete("/chat/session/:id", authenticate, guestSession, deleteSession);
router.get("/chat/session/:id/share", authenticate, guestSession, shareSession);
router.get("/chat/flashcards/:sessionId/export-anki", authenticate, guestSession, exportAnkiFlashcards);
router.get("/chat/flashcards/:sessionId/share", authenticate, guestSession, shareFlashcardDeck);
router.post("/ask", askLimiter, authenticate, guestSession, askChat);

module.exports = router;
