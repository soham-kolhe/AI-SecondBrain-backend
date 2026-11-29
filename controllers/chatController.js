const ChatSession = require("../models/ChatSession");
const FileModel = require("../models/File");
const FlashcardModel = require("../models/Flashcard");
const { chatModel } = require("../services/aiService");
const {
  getSerializableCommands,
  findCommand,
  fetchPineconeContext,
} = require("../utils/commandRegistry");

exports.exportAnkiFlashcards = async (req, res) => {
  const ownerId = req.ownerId || (req.user ? req.user.id : null);
  const { sessionId } = req.params;

  try {
    let flashcards = [];

    if (sessionId && sessionId !== 'default') {
      const session = await ChatSession.findOne({ _id: sessionId, userId: ownerId });
      if (session && Array.isArray(session.flashcards) && session.flashcards.length > 0) {
        flashcards = session.flashcards;
      }
    }

    if (flashcards.length === 0) {
      flashcards = await FlashcardModel.find({ userId: ownerId });
    }

    if (!flashcards || flashcards.length === 0) {
      return res.status(404).json({ error: "No flashcards found to export" });
    }

    const cleanField = (text) => {
      if (!text || typeof text !== 'string') return '';
      return text
        .replace(/\t/g, ' ')
        .replace(/\r?\n/g, '<br>');
    };

    const lines = flashcards.map(card => {
      const front = cleanField(card.question || card.front || '');
      const back = cleanField(card.correctAnswer || card.correct || card.answer || card.back || '');
      const topic = cleanField(card.topic || 'General');
      return `${front}\t${back}\t${topic}`;
    });

    const fileContent = lines.join('\n');

    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="study-deck.txt"');
    return res.send(fileContent);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
};

exports.getCommands = (req, res) => {
  res.json(getSerializableCommands());
};

exports.getSessions = async (req, res) => {
  const ownerId = req.ownerId || (req.user ? req.user.id : null);
  if (!ownerId) return res.json([]);
  try {
    const sessions = await ChatSession.find({ userId: ownerId })
      .select("title updatedAt")
      .sort({ updatedAt: -1 });
    res.json(sessions);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

exports.getSession = async (req, res) => {
  const ownerId = req.ownerId || (req.user ? req.user.id : null);
  if (!ownerId) return res.status(401).json({ error: "Unauthorized" });
  try {
    const session = await ChatSession.findOne({ _id: req.params.id, userId: ownerId });
    if (!session) return res.status(404).json({ error: "Session not found" });
    res.json(session);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

function cleanAndTitleCase(str) {
  if (!str) return "New Chat";
  // Remove emojis, symbols, logos, and special punctuation/markdown characters
  let clean = str.replace(/[\uE000-\uF8FF]|\uD83C[\uDC00-\uDFFF]|\uD83D[\uDC00-\uDFFF]|[\u2011-\u26FF]|\uD83E[\uDD10-\uDDFF]/g, "")
                 .replace(/[^\w\s-]/g, "")
                 .trim();
  if (!clean) return "New Chat";
  return clean.replace(
    /\w\S*/g,
    (txt) => txt.charAt(0).toUpperCase() + txt.substring(1).toLowerCase()
  );
}

exports.saveSession = async (req, res) => {
  const ownerId = req.ownerId || (req.user ? req.user.id : null);
  if (!ownerId) return res.json({ message: "Guest mode, not saved" });
  const { sessionId, title, chatHistory, summary, flashcards, activeFiles } = req.body;
  try {
    let session;
    if (sessionId) {
      const updateData = { chatHistory, summary, flashcards, updatedAt: Date.now() };
      if (activeFiles !== undefined) updateData.activeFiles = activeFiles;
      session = await ChatSession.findOneAndUpdate(
        { _id: sessionId, userId: ownerId },
        updateData,
        { new: true }
      );
      if (!session) {
        session = new ChatSession({
          userId: ownerId,
          title: title || "New Chat",
          chatHistory,
          summary,
          flashcards,
          activeFiles: activeFiles || [],
        });
        await session.save();
      }
    } else {
      let sessionTitle = title;
      if (!sessionTitle) {
        if (chatHistory && chatHistory.length > 0) {
          try {
            const firstMessage = chatHistory[0].text;
            const titleResponse = await chatModel.invoke([
              ["system", "You are a helpful assistant. Generate a short, 2 to 4 word title for this conversation based on the user's message. Do NOT include any emojis, logos, markdown, file extensions, or symbols. The title MUST be in Title Case (Capitalize The First Letter Of Each Word)."],
              ["human", firstMessage]
            ]);
            sessionTitle = titleResponse.content.trim().replace(/["']/g, "");
            sessionTitle = cleanAndTitleCase(sessionTitle);
          } catch (e) {
            sessionTitle = cleanAndTitleCase(chatHistory[0].text.substring(0, 30));
          }
        } else if (activeFiles && activeFiles.length > 0) {
          const baseName = activeFiles[0].replace(/\.[^/.]+$/, "");
          sessionTitle = cleanAndTitleCase(baseName.replace(/[_-]/g, " "));
        } else {
          sessionTitle = "New Chat";
        }
      }

      session = new ChatSession({
        userId: ownerId,
        title: sessionTitle,
        chatHistory,
        summary,
        flashcards,
        activeFiles: activeFiles || [],
      });
      await session.save();
    }
    res.json({ sessionId: session._id });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

exports.renameSession = async (req, res) => {
  const ownerId = req.ownerId || (req.user ? req.user.id : null);
  if (!ownerId) return res.status(401).json({ error: "Unauthorized" });
  const { title } = req.body;
  try {
    const session = await ChatSession.findOneAndUpdate(
      { _id: req.params.id, userId: ownerId },
      { title },
      { new: true }
    );
    if (!session) return res.status(404).json({ error: "Session not found" });
    res.json({ sessionId: session._id, title: session.title });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

exports.deleteSession = async (req, res) => {
  const ownerId = req.ownerId || (req.user ? req.user.id : null);
  if (!ownerId) return res.status(401).json({ error: "Unauthorized" });
  try {
    const session = await ChatSession.findOneAndDelete({ _id: req.params.id, userId: ownerId });
    if (!session) return res.status(404).json({ error: "Session not found" });
    res.json({ message: "Session deleted" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

exports.shareSession = async (req, res) => {
  const ownerId = req.ownerId || (req.user ? req.user.id : null);
  if (!ownerId) return res.status(401).json({ error: "Unauthorized" });
  try {
    const session = await ChatSession.findOne({ _id: req.params.id, userId: ownerId });
    if (!session) return res.status(404).json({ error: "Session not found" });
    const shareText = session.chatHistory
      .map(m => `${m.role === 'user' ? '🧑 You' : '🤖 AI'}: ${m.text}`)
      .join('\n\n');
    res.json({ title: session.title, shareText });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

exports.shareFlashcardDeck = async (req, res) => {
  const ownerId = req.ownerId || (req.user ? req.user.id : null);
  if (!ownerId) return res.status(401).json({ error: "Unauthorized" });
  try {
    const sessionId = req.params.sessionId;
    const session = await ChatSession.findOne({ _id: sessionId, userId: ownerId });
    let rawCards = [];

    if (session && Array.isArray(session.flashcards) && session.flashcards.length > 0) {
      rawCards = session.flashcards;
    } else {
      rawCards = await FlashcardModel.find({ userId: ownerId });
    }

    if (!rawCards || rawCards.length === 0) {
      return res.status(404).json({ error: "Flashcard deck not found" });
    }

    // Strip SM-2 progress fields (repetitions, interval, easeFactor, nextReviewDate, box)
    const cleanCards = rawCards.map((card, idx) => ({
      id: card._id || `card-${idx}`,
      question: card.question || card.front || "",
      options: card.options || [],
      correctAnswer: card.correctAnswer || card.correct || card.answer || "",
      explanation: card.explanation || card.citation || "",
      topic: card.topic || "General",
      difficulty: card.difficulty || "Medium"
    }));

    const shareText = cleanCards
      .map((c, i) => `🎴 Card ${i + 1} [${c.topic}]:\nQ: ${c.question}\nA: ${c.correctAnswer}\nExplanation: ${c.explanation}`)
      .join('\n\n---\n\n');

    res.json({
      title: session ? `${session.title} - Flashcard Deck` : "Shared Flashcard Deck",
      flashcards: cleanCards,
      shareText
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

exports.askChat = async (req, res) => {
  const { question, strictMode, mode, activeFile } = req.body;
  const isCommand = typeof question === "string" && question.trim().startsWith("/");
  const ownerId = req.ownerId;

  // 0. CAP QUESTION LENGTH
  const maxQuestionLen = parseInt(process.env.MAX_QUESTION_LENGTH || "1000", 10);
  if (typeof question !== "string" || !question.trim()) {
    return res.status(400).json({ error: "Question cannot be empty." });
  }
  if (question.length > maxQuestionLen) {
    return res.status(400).json({
      error: `Question exceeds maximum allowed length of ${maxQuestionLen} characters (length: ${question.length}).`,
      code: "QUESTION_TOO_LONG"
    });
  }

  // 1. COMMAND DISPATCHER (Single Registry Pattern)
  if (isCommand) {
    const parts = question.trim().split(" ");
    const commandName = parts[0].toLowerCase();
    const filename = parts.slice(1).join(" ").trim();

    const cmdSpec = findCommand(commandName);
    if (!cmdSpec) {
      return res.json({ answer: `Unknown command: ${commandName}` });
    }

    if (cmdSpec.requiresAuth && !req.user) {
      return res.status(401).json({
        error: `Please log in to use ${cmdSpec.name}.`,
        code: "AUTH_REQUIRED"
      });
    }

    // Quota and Global LLM Cap protection for command execution
    const llmCommands = {
      "/quiz": "quiz",
      "/10": "quiz",
      "/sprint": "quiz",
      "/weak": "quiz",
      "/summary": "chat",
      "/explain": "chat",
      "/paper": "chat",
      "/mock": "chat",
      "/exam": "chat",
      "/sample": "chat",
      "/viva": "chat",
      "/oral": "chat",
      "/interview": "chat",
    };

    const quotaCategory = llmCommands[commandName];
    if (quotaCategory) {
      const { checkAndIncrementGlobalLlmCap, checkAndIncrementQuota } = require("../services/quotaService");
      const globalCap = await checkAndIncrementGlobalLlmCap();
      if (!globalCap.allowed) {
        return res.status(globalCap.status || 429).json({
          error: globalCap.message,
          code: globalCap.code || "GLOBAL_QUOTA_EXCEEDED"
        });
      }

      if (quotaCategory === "chat" || commandName === "/weak") {
        const quota = await checkAndIncrementQuota(ownerId, quotaCategory, !!req.user);
        if (!quota.allowed) {
          return res.status(quota.status || 429).json({
            error: quota.message,
            code: quota.status === 401 ? "AUTH_REQUIRED" : "DAILY_QUOTA_EXCEEDED"
          });
        }
      }
    }

    try {
      return await cmdSpec.handler({
        req,
        res,
        question,
        filename,
        ownerId,
        activeFile,
        mode,
        strictMode
      });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  }

  // 2. STANDARD RAG CHAT (Server-Sent Events Streaming)
  const { checkAndIncrementGlobalLlmCap, checkAndIncrementQuota } = require("../services/quotaService");

  // Check global LLM cap
  const globalCap = await checkAndIncrementGlobalLlmCap();
  if (!globalCap.allowed) {
    return res.status(globalCap.status || 429).json({
      error: globalCap.message,
      code: globalCap.code || "GLOBAL_QUOTA_EXCEEDED"
    });
  }

  // Check daily chat quota
  const quota = await checkAndIncrementQuota(ownerId, "chat", !!req.user);
  if (!quota.allowed) {
    return res.status(quota.status || 429).json({
      error: quota.message,
      code: quota.status === 401 ? "AUTH_REQUIRED" : "DAILY_QUOTA_EXCEEDED"
    });
  }

  try {
    const { containsFilter } = require("../utils/regexSafe");

    let activeFileNames = [];
    if (Array.isArray(req.body.activeFiles) && req.body.activeFiles.length > 0) {
      activeFileNames = req.body.activeFiles.map(f => typeof f === 'string' ? f.trim() : '').filter(Boolean);
    } else if (typeof activeFile === 'string' && activeFile.trim()) {
      if (activeFile.includes(',')) {
        activeFileNames = activeFile.split(',').map(f => f.trim()).filter(Boolean);
      } else {
        activeFileNames = [activeFile.trim()];
      }
    }

    let context = "";
    let sources = [];

    if (activeFileNames.length > 1) {
      // MULTI-FILE CHAT FLOW
      const multiContexts = [];
      const multiSources = [];

      for (const fname of activeFileNames) {
        const file = await FileModel.findOne({ userId: ownerId, name: containsFilter(fname) });
        const sName = file ? file.name : fname;
        const result = await fetchPineconeContext(question, ownerId, 3, sName);
        if (result.context) {
          multiContexts.push(`=== Document: ${sName} ===\n${result.context}`);
          multiSources.push(...result.sources);
        }
      }

      context = multiContexts.join("\n\n");
      sources = [...new Set(multiSources)];
    } else {
      // SINGLE-FILE CHAT FLOW (Identical to before)
      let sourceFile = null;
      const singleFile = activeFileNames[0] || null;
      if (singleFile) {
        const file = await FileModel.findOne({ userId: ownerId, name: containsFilter(singleFile) });
        if (file) sourceFile = file.name;
      }

      const result = await fetchPineconeContext(question, ownerId, 4, sourceFile);
      context = result.context;
      sources = result.sources;
    }

    let strictPrompt = `You are a Strict Student Assistant. RULES:\n1. Use ONLY the provided context to answer. \n2. If the answer is NOT in the context, say EXACTLY: "Bhai, ye tere notes mein nahi hai, shayad sir ne nahi padhaya."\n3. Do not use your own knowledge or the internet.\n4. No citation brackets like [a], [b].`;
    let normalPrompt = `You are a helpful assistant. Use the context to answer, but if it's missing, you can provide general guidance while mentioning it's not in the notes.`;

    if (activeFileNames.length > 1) {
      strictPrompt += `\n5. If comparing or contrasting concepts across documents, explicitly analyze and highlight differences and similarities between each source document.`;
      normalPrompt += ` If comparing or contrasting concepts across documents, explicitly analyze and highlight differences and similarities between each source document.`;
    }

    let testPrompt = `You are an AI Examiner and Academic Assessor evaluating the student based on their notes context.
- If the student is answering a viva/exam question or explaining a concept:
  1. Grade their response strictly out of 5 marks (e.g. 🎯 **Score: 4/5 Marks**).
  2. Detail **✅ Strong Points** (concepts they accurately explained).
  3. Detail **⚠️ Missing Technical Keywords / Gaps** (key scientific terms, formulas, or points they missed).
  4. Provide the **💡 Model Exam Answer** (concise, bulleted full-mark answer).
  5. Conclude with **🎙️ Next Viva Question** to keep the assessment practice going!
- If the student is asking a question about a test or syllabus, answer with high academic rigor and offer to test them.
Base all evaluations on the document context.`;

    const activeSystemPrompt = mode === 'test' ? testPrompt : (strictMode ? strictPrompt : normalPrompt);

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    if (res.flushHeaders) res.flushHeaders();

    const stream = await chatModel.stream([
      ["system", activeSystemPrompt],
      ["system", `Context: ${context}`],
      ["human", question],
    ]);

    let fullAnswer = "";
    for await (const chunk of stream) {
      const token = chunk.content;
      if (token) {
        fullAnswer += token;
        res.write(`data: ${JSON.stringify({ token })}\n\n`);
      }
    }

    let finalAnswer = fullAnswer;
    let finalSources = [...sources];
    if (mode === "study" || mode === "research") {
      try {
        const queryGen = await chatModel.invoke([
          ["system", "You are a search query optimizer. Given a student's question and context snippet, generate a short, 2 to 3 word search query suitable for finding relevant educational explanation videos on YouTube. Return ONLY the search query. No quote marks, no emojis, no punctuation."],
          ["human", `Question: ${question}\nContext snippet: ${context.substring(0, 1000)}`]
        ]);
        const searchTerm = queryGen.content.trim().replace(/["']/g, "");
        const { searchYouTube } = require("../services/youtubeService");
        const videos = await searchYouTube(searchTerm);
        if (videos && videos.length > 0) {
          const links = videos.map(v => `- [${v.title}](${v.url})`).join("\n");
          const ytText = `\n\n📺 **Recommended YouTube Reference:**\n${links}`;
          finalAnswer += ytText;
          finalSources = [...finalSources, ...videos.map(v => v.url)];
          res.write(`data: ${JSON.stringify({ token: ytText })}\n\n`);
        }
      } catch (e) {
        // Fallback silently if YouTube scraper fails
      }
    }

    res.write(`data: ${JSON.stringify({ done: true, fullText: finalAnswer, sources: finalSources })}\n\n`);
    res.end();
  } catch (err) {
    if (!res.headersSent) {
      res.status(500).json({ error: err.message });
    } else {
      res.write(`data: ${JSON.stringify({ error: err.message })}\n\n`);
      res.end();
    }
  }
};
