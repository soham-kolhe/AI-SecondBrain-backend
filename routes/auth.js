const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { getClientIp } = require('../middlewares/rateLimiter');

// --- Rate limiting for auth routes ---
const rateLimit = new Map();
const AUTH_WINDOW = 15 * 60 * 1000; // 15 minutes
const AUTH_MAX = 100; // max 100 auth attempts per 15 min

const authLimiter = (req, res, next) => {
    const ip = getClientIp(req);
    const now = Date.now();
    const timestamps = rateLimit.get(ip) || [];
    const valid = timestamps.filter(t => now - t < AUTH_WINDOW);
    if (valid.length >= AUTH_MAX) {
        return res.status(429).json({ error: 'Too many attempts. Please try again later.' });
    }
    valid.push(now);
    rateLimit.set(ip, valid);
    next();
};

// Clean up stale entries every 15 minutes
const cleanupInterval = setInterval(() => {
    const now = Date.now();
    for (const [ip, timestamps] of rateLimit) {
        const valid = timestamps.filter(t => now - t < AUTH_WINDOW);
        if (valid.length === 0) rateLimit.delete(ip);
        else rateLimit.set(ip, valid);
    }
}, AUTH_WINDOW);
cleanupInterval.unref();

// 📝 SIGNUP — with input validation
router.post('/signup', authLimiter, async (req, res) => {
    try {
        const { name, email, password, inviteCode } = req.body;

        // Check optional registration invite code
        const requiredInvite = process.env.REGISTRATION_INVITE_CODE && process.env.REGISTRATION_INVITE_CODE.trim();
        if (requiredInvite) {
            if (!inviteCode || inviteCode.trim() !== requiredInvite) {
                return res.status(403).json({
                    error: "A valid registration invite code is required to sign up.",
                    code: "INVITE_CODE_REQUIRED"
                });
            }
        }

        // Input validation
        if (!name || !email || !password) {
            return res.status(400).json({ error: "All fields are required." });
        }
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            return res.status(400).json({ error: "Invalid email format." });
        }
        if (password.length < 6) {
            return res.status(400).json({ error: "Password must be at least 6 characters." });
        }

        const hashedPassword = await bcrypt.hash(password, 10);
        const user = new User({ name, email, password: hashedPassword });
        await user.save();
        const token = jwt.sign({ id: user._id.toString() }, process.env.JWT_SECRET, { expiresIn: '7d' });
        res.status(201).json({
            message: "User created!",
            token,
            user: { name: user.name, email: user.email, id: user._id }
        });
    } catch (err) {
        if (err.code === 11000) {
            return res.status(400).json({ error: "Email already exists! Please log in." });
        }
        res.status(400).json({ error: err.message || "Registration failed." });
    }
});

// 🔑 LOGIN — with try-catch and validation
router.post('/login', authLimiter, async (req, res) => {
    try {
        const { email, password } = req.body;

        if (!email || !password) {
            return res.status(400).json({ error: "Email and password are required." });
        }

        const user = await User.findOne({ email });
        if (!user) return res.status(404).json({ error: "User not found!" });

        const isMatch = await bcrypt.compare(password, user.password);
        if (!isMatch) return res.status(400).json({ error: "Invalid credentials!" });

        const token = jwt.sign({ id: user._id.toString() }, process.env.JWT_SECRET, { expiresIn: '7d' });
        res.json({ token, user: { name: user.name, email: user.email, id: user._id } });
    } catch (err) {
        res.status(500).json({ error: "Login failed. Please try again." });
    }
});

module.exports = router;