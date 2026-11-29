const { z } = require("zod");
const FileModel = require("../models/File");
const FlashcardModel = require("../models/Flashcard");
const UserAnalytics = require("../models/UserAnalytics");
const { chatModel, paperChatModel, embeddings } = require("../services/aiService");
const { Pinecone } = require("@pinecone-database/pinecone");
const { containsFilter } = require("./regexSafe");
const { searchYouTube } = require("../services/youtubeService");

// ── Zod Schema for Structured MCQ Output ──
const mcqSchema = z.object({
  mcqs: z.array(
    z.object({
      question: z.string(),
      options: z.array(z.string()).length(4),
      correct: z.string(),
      explanation: z.string().optional(),
      topic: z.string().optional(),
      difficulty: z.string().optional(),
      citation: z.string().optional(),
    })
  ),
});

function getStructuredQuizModel() {
  return chatModel.withStructuredOutput(mcqSchema);
}

const MCQ_SYSTEM_PROMPT = `You are an expert quiz generator. You MUST generate Multiple Choice Questions based ONLY on the provided context.

CRITICAL RULES:
1. Return ONLY valid structured output.
2. Each question MUST have exactly 4 options.
3. The "correct" field MUST be one of the options verbatim.
4. Include a citation field containing the exact source (e.g., "Source: Page 4 of Chapter 1" or document Name).
5. Make questions progressively harder.`;

async function fetchPineconeContext(query, ownerId, topK = 6, sourceFile = null) {
  const queryVector = await embeddings.embedQuery(query);
  const pc = new Pinecone({ apiKey: process.env.PINECONE_API_KEY });
  const describeIndex = await pc.describeIndex(process.env.PINECONE_INDEX.trim());

  const filter = { userId: ownerId };
  if (sourceFile) {
    filter.source = { $eq: sourceFile };
  }

  const searchRes = await fetch(`https://${describeIndex.host}/query`, {
    method: "POST",
    headers: { "Api-Key": process.env.PINECONE_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ vector: queryVector, topK, includeMetadata: true, namespace: "student-notes", filter }),
  });

  const data = await searchRes.json();
  const validMatches = data.matches ? data.matches.filter(m => m.score > 0.75) : [];
  
  if (validMatches.length === 0) {
    return { context: "", sources: [] };
  }

  const sources = [...new Set(validMatches.map((m) => m.metadata.source))];
  const context = validMatches.map((m) => m.metadata.text).join("\n---\n");
  return { context, sources };
}

async function fetchRankedPineconeContext(contextQuery, ownerId, topK = 8, sourceFile = null) {
  let subQueries = [contextQuery];

  if (sourceFile) {
    try {
      const fileDoc = await FileModel.findOne({ userId: ownerId, name: containsFilter(sourceFile) });
      if (fileDoc && Array.isArray(fileDoc.aiNotes) && fileDoc.aiNotes.length > 0) {
        const concepts = fileDoc.aiNotes.map(n => n.concept).filter(Boolean);
        if (concepts.length > 0) {
          subQueries = [
            contextQuery,
            `Core definitions, formulas, and principles of ${concepts[0] || sourceFile}`,
            `Key applications, rules, and examples of ${concepts[1] || concepts[0] || sourceFile}`,
          ].slice(0, Math.min(3, concepts.length + 1));
        }
      }
    } catch (e) {
      // Fallback silently if file lookup fails
    }
  }

  if (subQueries.length < 2) {
    subQueries = [
      contextQuery,
      `${contextQuery} core definitions and formulas`,
      `${contextQuery} key examples and principles`,
    ];
  }

  const chunkMap = new Map();

  for (const qStr of subQueries) {
    try {
      const queryVector = await embeddings.embedQuery(qStr);
      const pc = new Pinecone({ apiKey: process.env.PINECONE_API_KEY });
      const describeIndex = await pc.describeIndex(process.env.PINECONE_INDEX.trim());

      const filter = { userId: ownerId };
      if (sourceFile) {
        filter.source = { $eq: sourceFile };
      }

      const searchRes = await fetch(`https://${describeIndex.host}/query`, {
        method: "POST",
        headers: { "Api-Key": process.env.PINECONE_API_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({ vector: queryVector, topK: 6, includeMetadata: true, namespace: "student-notes", filter }),
      });

      const data = await searchRes.json();
      if (data && Array.isArray(data.matches)) {
        for (const m of data.matches) {
          if (!m.metadata || !m.metadata.text) continue;
          const chunkText = m.metadata.text;
          const score = m.score || 0;

          if (chunkMap.has(chunkText)) {
            const existing = chunkMap.get(chunkText);
            if (score > 0.8) {
              existing.frequency += 1;
            }
            if (score > existing.maxScore) {
              existing.maxScore = score;
            }
          } else if (score > 0.75) {
            chunkMap.set(chunkText, {
              text: chunkText,
              source: m.metadata.source || sourceFile || "notes",
              frequency: score > 0.8 ? 1 : 0,
              maxScore: score,
            });
          }
        }
      }
    } catch (e) {
      // Skip failed query
    }
  }

  const allRankedChunks = Array.from(chunkMap.values());
  if (allRankedChunks.length === 0) {
    return await fetchPineconeContext(contextQuery, ownerId, topK, sourceFile);
  }

  allRankedChunks.sort((a, b) => {
    if (b.frequency !== a.frequency) {
      return b.frequency - a.frequency;
    }
    return b.maxScore - a.maxScore;
  });

  const selectedChunks = allRankedChunks.slice(0, topK);
  const sources = [...new Set(selectedChunks.map(c => c.source))];
  const context = selectedChunks.map(c => c.text).join("\n---\n");

  return { context, sources };
}

async function generateMCQs({ contextQuery, promptText, count = 10, ownerId, isUserLoggedIn = false, sourceFile = null }) {
  const { context, sources } = await fetchRankedPineconeContext(
    contextQuery,
    ownerId,
    count >= 8 ? 8 : 6,
    sourceFile
  );

  const modelPrompt = promptText || `Generate ${count} MCQs based on the context.`;
  const quizData = await getStructuredQuizModel().invoke([
    ["system", MCQ_SYSTEM_PROMPT],
    ["system", `Document Context:\n${context}`],
    ["human", modelPrompt],
  ]);

  if (!quizData || !Array.isArray(quizData.mcqs)) {
    throw new Error("Invalid MCQ structure returned by AI model");
  }

  let formattedFlashcards = quizData.mcqs.map((q) => ({
    ...q,
    correctAnswer: q.correct,
  }));

  if (isUserLoggedIn) {
    const flashcardsToSave = quizData.mcqs.map((q) => ({
      userId: ownerId,
      topic: q.topic || "General",
      difficulty: q.difficulty || "Medium",
      question: q.question,
      options: q.options,
      correctAnswer: q.correct,
      explanation: q.explanation || q.citation || "No explanation provided.",
      nextReviewDate: new Date(Date.now() + 24 * 60 * 60 * 1000),
    }));
    const savedCards = await FlashcardModel.insertMany(flashcardsToSave);
    if (Array.isArray(savedCards)) {
      formattedFlashcards = savedCards.map((savedCard, idx) => ({
        ...formattedFlashcards[idx],
        _id: savedCard._id,
      }));
    }
  }

  return {
    flashcards: formattedFlashcards,
    sources,
    context,
  };
}

// ── Single Source of Truth Command Registry ──
const COMMANDS = [
  {
    name: "/help",
    aliases: [],
    desc: "Show all available commands",
    args: "",
    modes: ["study", "test", "research"],
    requiresAuth: false,
    handler: async ({ res, mode }) => {
      const activeMode = mode || "study";
      const availableCmds = getCommandsForMode(activeMode);
      const helpList = availableCmds
        .map(c => `- **${c.name}**${c.args ? ' ' + c.args : ''}: ${c.desc}`)
        .join("\n");
      return res.json({
        answer: `**Available Commands (${activeMode} mode):**\n\n${helpList}`,
        type: "help"
      });
    }
  },
  {
    name: "/summary",
    aliases: [],
    desc: "Summarize active document",
    args: "[file]",
    modes: ["study", "test"],
    requiresAuth: false,
    handler: async ({ res, filename, activeFile, ownerId }) => {
      let targetFile = filename || activeFile;
      if (!targetFile) {
        const lastFile = await FileModel.findOne({ userId: ownerId }).sort({ uploadDate: -1 });
        if (lastFile) {
          targetFile = lastFile.name;
        }
      }

      if (!targetFile) {
        return res.json({ answer: "⚠️ No document found in this Brain. Please upload a PDF first to generate a summary.", type: "error" });
      }

      const file = await FileModel.findOne({ userId: ownerId, name: containsFilter(targetFile) });
      const sourceFile = file ? file.name : null;

      const { context, sources } = await fetchPineconeContext(`Summary and key concepts of ${sourceFile || targetFile}`, ownerId, 8, sourceFile);
      if (!context) {
        return res.json({ answer: `⚠️ Could not find any retrieved content for **${targetFile}**. Please make sure the file is uploaded correctly.`, type: "error" });
      }

      const aiResponse = await chatModel.invoke([
        ["system", `You are a study assistant. Generate a highly structured summary of the document context in HTML collapsible accordions using the <details> and <summary> tags.
        
Create exactly three sections:
1. <details><summary><b>📖 Key Definitions</b></summary>
<br/>
List key terms, definitions, and acronyms from the context in bullet points. Explain each term clearly in 1 sentence.
</details>

2. <details><summary><b>⚙️ Formulae & Rules</b></summary>
<br/>
List important equations, formulae, guidelines, rules, methodologies, or processes found in the context.
</details>

3. <details><summary><b>📝 Main Summary</b></summary>
<br/>
Provide a concise, high-level summary of the main subject matter, findings, or message of the document in 3-5 bullet points.
</details>

Make sure to format the content inside the details blocks beautifully using standard markdown bullet points, bold text, etc. Do NOT wrap the entire output in code fences (like \`\`\`html or \`\`\`xml).`],
        ["system", `Context:\n${context}`],
        ["human", `Generate the collapsible interactive summary for the document "${targetFile}".`],
      ]);

      let finalSummary = aiResponse.content;
      let finalSources = [...sources];
      try {
        const cleanName = targetFile.replace(/\.[^/.]+$/, "");
        const videos = await searchYouTube(cleanName);
        if (videos && videos.length > 0) {
          const links = videos.map(v => `- [${v.title}](${v.url})`).join("\n");
          finalSummary += `\n\n📺 **Recommended YouTube Reference:**\n${links}`;
          finalSources = [...finalSources, ...videos.map(v => v.url)];
        }
      } catch (e) {
        // Fallback silently if YouTube scraper fails
      }

      return res.json({
        answer: finalSummary,
        sources: finalSources,
        type: "document_summary"
      });
    }
  },
  {
    name: "/explain",
    aliases: [],
    desc: "Detailed concept explanation with notes & videos",
    args: "[concept]",
    modes: ["study", "test", "research"],
    requiresAuth: false,
    handler: async ({ res, filename, activeFile, ownerId }) => {
      if (!filename) {
        return res.json({ answer: "What concept or topic should I explain? (Example: /explain Mitosis)", type: "prompt" });
      }

      let sourceFile = null;
      if (activeFile) {
        const file = await FileModel.findOne({ userId: ownerId, name: containsFilter(activeFile) });
        if (file) sourceFile = file.name;
      }

      const { context, sources } = await fetchPineconeContext(filename, ownerId, 6, sourceFile);
      const aiResponse = await chatModel.invoke([
        ["system", `You are a Senior Educator. Explain the concept requested by the student clearly, using bullet points, a summary, and key takeaways. Base your explanation on the student's notes context if available, otherwise general knowledge.
        Context:\n${context}`],
        ["human", `Explain the concept: "${filename}"`],
      ]);

      let finalExplain = aiResponse.content;
      let finalSources = [...sources];
      try {
        const videos = await searchYouTube(filename);
        if (videos && videos.length > 0) {
          const links = videos.map(v => `- [${v.title}](${v.url})`).join("\n");
          finalExplain += `\n\n📺 **Recommended YouTube Reference:**\n${links}`;
          finalSources = [...finalSources, ...videos.map(v => v.url)];
        }
      } catch (e) {
        // Fallback silently if YouTube scraper fails
      }

      return res.json({
        answer: finalExplain,
        sources: finalSources,
        type: "concept_explanation"
      });
    }
  },
  {
    name: "/yt",
    aliases: [],
    desc: "Search YouTube educational videos",
    args: "[topic]",
    modes: ["study", "test", "research"],
    requiresAuth: false,
    handler: async ({ res, filename }) => {
      if (!filename) {
        return res.json({ answer: "What topic do you want to search videos for on YouTube? (Example: /yt photosynthesis)", type: "prompt" });
      }
      let finalAnswer = `Here are the top YouTube videos found for **${filename}**:`;
      let finalSources = [];
      try {
        const videos = await searchYouTube(filename);
        if (videos && videos.length > 0) {
          const links = videos.map(v => `- [${v.title}](${v.url})`).join("\n");
          finalAnswer += `\n${links}`;
          finalSources = videos.map(v => v.url);
        }
      } catch (e) {
        const ytUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(filename)}`;
        finalAnswer += `\n- [Search YouTube for "${filename}"](${ytUrl})`;
        finalSources = [ytUrl];
      }
      return res.json({
        answer: finalAnswer,
        sources: finalSources,
        type: "youtube_search"
      });
    }
  },
  {
    name: "/files",
    aliases: [],
    desc: "List uploaded study materials",
    args: "",
    modes: ["study", "test"],
    requiresAuth: false,
    handler: async ({ res, ownerId }) => {
      const files = await FileModel.find({ userId: ownerId });
      const fileList = files.map(f => f.name);
      return res.json({
        answer: fileList.length > 0 ? "**Your Uploaded Files:**\n" + fileList.map(n => `- ${n}`).join("\n") : "No files uploaded yet.",
        type: "file_list"
      });
    }
  },
  {
    name: "/start",
    aliases: [],
    desc: "Set target file or topic context for testing",
    args: "[filename]",
    modes: ["test", "study"],
    requiresAuth: false,
    handler: async ({ res, filename, ownerId }) => {
      if (!filename) {
        return res.json({ answer: "Which file or topic should we test today? (Example: /start document.pdf or /start Machine Learning)", type: "prompt" });
      }
      
      const file = await FileModel.findOne({ userId: ownerId, name: containsFilter(filename) });
      const targetName = file ? file.name : filename;
      
      return res.json({
        answer: `Context set to: **${targetName}**. Type \`/quiz\` or \`/sprint\` to generate questions!`, 
        activeFile: targetName,
        type: "assessment_start"
      });
    }
  },
  {
    name: "/quiz",
    aliases: ["/10"],
    desc: "Generate 10 MCQs quiz",
    args: "[file]",
    modes: ["test", "study"],
    requiresAuth: false,
    handler: async ({ req, res, filename, activeFile, ownerId }) => {
      const { checkAndIncrementQuota } = require("../services/quotaService");
      const quota = await checkAndIncrementQuota(ownerId, "quiz", !!req.user);
      if (!quota.allowed) {
        return res.status(quota.status || 429).json({
          error: quota.message,
          code: quota.status === 401 ? "AUTH_REQUIRED" : "DAILY_QUOTA_EXCEEDED"
        });
      }

      const targetFile = filename || activeFile;
      let sourceFile = null;
      if (targetFile) {
        const file = await FileModel.findOne({ userId: ownerId, name: containsFilter(targetFile) });
        if (file) sourceFile = file.name;
      }

      try {
        const { flashcards, sources } = await generateMCQs({
          contextQuery: `Additional challenging topics from ${sourceFile || targetFile || "the notes"}`,
          promptText: `Generate 10 NEW and DIFFERENT challenging MCQs from "${sourceFile || targetFile || "the notes"}".`,
          count: 10,
          ownerId,
          isUserLoggedIn: !!req.user,
          sourceFile,
        });

        return res.json({
          answer: "Here are your 10 MCQs. Good luck!",
          flashcards,
          sources,
        });
      } catch (err) {
        return res.json({
          answer: "⚠️ Sorry, I had trouble generating structured quiz output. Please run `/quiz` again.",
          flashcards: [],
          sources: [],
        });
      }
    }
  },
  {
    name: "/sprint",
    aliases: [],
    desc: "Timed revision sprint over all active files (default 30m)",
    args: "[minutes]",
    modes: ["test", "study"],
    requiresAuth: true,
    handler: async ({ req, res, filename, activeFile, ownerId }) => {
      const { checkAndIncrementQuota } = require("../services/quotaService");
      const quota = await checkAndIncrementQuota(ownerId, "quiz", true);
      if (!quota.allowed) {
        return res.status(quota.status || 429).json({
          error: quota.message,
          code: "DAILY_QUOTA_EXCEEDED"
        });
      }

      // 1. Parse optional minutes argument (default 30)
      const parsedMinutes = parseInt(filename, 10);
      const minutes = !isNaN(parsedMinutes) && parsedMinutes > 0 ? parsedMinutes : 30;
      const count = Math.min(20, Math.max(5, Math.round(minutes / 2)));

      try {
        // 2. Fetch all user files for ownerId
        let targetFiles = await FileModel.find({ userId: ownerId });
        if (targetFiles.length === 0 && activeFile) {
          targetFiles = [{ name: activeFile }];
        }

        // 3. Interleave context chunks from each file
        const fileContexts = [];
        const allSources = [];

        if (targetFiles.length > 0) {
          for (const file of targetFiles) {
            const { context, sources } = await fetchPineconeContext(
              `Key concepts, rules, and definitions from ${file.name}`,
              ownerId,
              4,
              file.name
            );
            if (context) {
              fileContexts.push({ fileName: file.name, chunks: context.split("\n---\n") });
              allSources.push(...sources);
            }
          }
        }

        const interleavedChunks = [];
        const maxChunks = fileContexts.length > 0 ? Math.max(...fileContexts.map(f => f.chunks.length)) : 0;
        for (let i = 0; i < maxChunks; i++) {
          for (const fc of fileContexts) {
            if (fc.chunks[i]) {
              interleavedChunks.push(`[${fc.fileName}] ${fc.chunks[i]}`);
            }
          }
        }
        const interleavedContext = interleavedChunks.join("\n---\n");

        // 4. Fetch weak topics for ownerId from UserAnalytics if any exist
        let weakTopicNames = [];
        try {
          const weakTopics = await UserAnalytics.find({ userId: ownerId, wrongCount: { $gt: 0 } })
            .sort({ wrongCount: -1 })
            .limit(3);
          weakTopicNames = weakTopics.map(t => t.topic);
        } catch (e) {
          // Fallback silently if analytics not present
        }

        // 5. Build prompt and generate MCQs
        let promptText = `Generate ${count} mixed MCQs for a ${minutes}-minute timed revision sprint covering key concepts across all provided document notes.`;
        if (weakTopicNames.length > 0) {
          promptText += ` Weight question generation heavily toward the student's weak topics first: ${weakTopicNames.join(", ")}, then cover other core topics.`;
        }

        const { flashcards, sources } = await generateMCQs({
          contextQuery: `Mixed concepts and weak topics: ${weakTopicNames.join(", ")}`,
          promptText,
          count,
          ownerId,
          isUserLoggedIn: !!req.user,
        });

        const weakNote = weakTopicNames.length > 0 ? ` Weighting weak topics: **${weakTopicNames.join(", ")}**.` : "";
        return res.json({
          answer: `⚡ **${minutes}-Minute Timed Sprint (${count} MCQs)**.${weakNote} Good luck!`,
          flashcards,
          sources: [...new Set([...allSources, ...sources])],
        });
      } catch (err) {
        return res.json({
          answer: "⚠️ Sorry, I had trouble generating the revision sprint. Please run `/sprint` again.",
          flashcards: [],
          sources: [],
        });
      }
    }
  },
  {
    name: "/weak",
    aliases: [],
    desc: "Target weak topics (Login required)",
    args: "",
    modes: ["test", "study"],
    requiresAuth: true,
    handler: async ({ req, res, ownerId }) => {
      const weakTopics = await UserAnalytics.find({ userId: ownerId, wrongCount: { $gt: 0 } })
        .sort({ wrongCount: -1 }).limit(3);

      if (weakTopics.length === 0) {
        return res.json({ answer: "No weak topics logged yet. Complete standard assessments first!", type: "error" });
      }

      const topicNames = weakTopics.map(t => t.topic);

      try {
        const { flashcards, sources } = await generateMCQs({
          contextQuery: `Focus on these topics: ${topicNames.join(", ")}`,
          promptText: `The student is weak in these specific topics: ${topicNames.join(", ")}. Generate 10 MCQs that specifically target ONLY these weak areas.`,
          count: 10,
          ownerId,
          isUserLoggedIn: !!req.user,
        });

        return res.json({
          answer: `Targeting your weak areas: **${topicNames.join(", ")}**`,
          flashcards,
          sources,
        });
      } catch (err) {
        return res.json({
          answer: "⚠️ Sorry, I had trouble generating weak topics quiz format. Please run `/weak` again.",
          flashcards: [],
          sources: [],
        });
      }
    }
  },
  {
    name: "/stats",
    aliases: [],
    desc: "View performance report (Login required)",
    args: "",
    modes: ["test", "study"],
    requiresAuth: true,
    handler: async ({ res, ownerId }) => {
      const weakTopics = await UserAnalytics.find({ userId: ownerId, wrongCount: { $gt: 0 } })
        .sort({ wrongCount: -1 });

      const msg = weakTopics.length > 0
        ? "**Your Performance Report:**\n" + weakTopics.map(t => `- **${t.topic}** — ${t.wrongCount}× missed (${t.source || 'quiz'})`).join('\n')
        : "No stats logged yet. Complete assessments first.";

      return res.json({ answer: msg, type: "stats", weakTopics });
    }
  },
  {
    name: "/paper",
    aliases: ["/sample", "/mock", "/exam"],
    desc: "Generate sample exam question paper with marking scheme [preset/blueprint]",
    args: "[unit|midterm|final|custom]",
    modes: ["test", "study"],
    requiresAuth: true,
    handler: async ({ res, filename, activeFile, ownerId }) => {
      let patternSpec = (filename || "midterm").trim();
      let sourceFile = null;

      if (activeFile) {
        const file = await FileModel.findOne({ userId: ownerId, name: containsFilter(activeFile) });
        if (file) sourceFile = file.name;
      }

      if (!sourceFile && patternSpec) {
        const tokens = patternSpec.split(" ");
        for (let i = tokens.length; i >= 1; i--) {
          const candidate = tokens.slice(0, i).join(" ");
          const file = await FileModel.findOne({ userId: ownerId, name: containsFilter(candidate) });
          if (file) {
            sourceFile = file.name;
            patternSpec = tokens.slice(i).join(" ").trim() || "midterm";
            break;
          }
        }
      }

      if (!sourceFile) {
        const lastFile = await FileModel.findOne({ userId: ownerId }).sort({ uploadDate: -1 });
        if (lastFile) {
          sourceFile = lastFile.name;
        }
      }

      if (!sourceFile) {
        return res.json({
          answer: "⚠️ No document found in this Brain. Please upload a PDF or study notes first to generate a sample exam paper.",
          type: "error"
        });
      }

      let patternPrompt = "";
      let paperTitle = "";
      let totalMarks = "";
      let duration = "";

      const lowerPattern = patternSpec.toLowerCase();
      if (lowerPattern.includes("unit") || lowerPattern === "25") {
        paperTitle = "Unit Test Examination";
        totalMarks = "25 Marks";
        duration = "45 Minutes";
        patternPrompt = `Format: Unit Assessment (25 Marks total, 45 Minutes)
- SECTION A: Objective & MCQs (5 Questions × 1 Mark = 5 Marks)
- SECTION B: Short Answer Questions (4 Questions × 2 Marks = 8 Marks)
- SECTION C: Long / Application Questions (3 Questions × 4 Marks = 12 Marks)`;
      } else if (lowerPattern.includes("final") || lowerPattern.includes("semester") || lowerPattern === "80" || lowerPattern === "100") {
        paperTitle = "Comprehensive Semester Final Examination";
        totalMarks = "80 Marks";
        duration = "3 Hours";
        patternPrompt = `Format: Semester / Final Board Exam (80 Marks total, 3 Hours)
- SECTION A: Multiple Choice & Conceptual Fillers (10 Questions × 1 Mark = 10 Marks)
- SECTION B: Short Concept & Reasoning Questions (8 Questions × 3 Marks = 24 Marks)
- SECTION C: Analytical, Numerical & Derivations (6 Questions × 5 Marks = 30 Marks)
- SECTION D: Comprehensive Case Study / Application Question (2 Questions × 8 Marks = 16 Marks)`;
      } else if (lowerPattern.includes("mid") || lowerPattern === "50" || !filename) {
        paperTitle = "Mid-Term Examination Paper";
        totalMarks = "50 Marks";
        duration = "1.5 Hours";
        patternPrompt = `Format: Mid-Term Examination (50 Marks total, 90 Minutes)
- SECTION A: MCQs & Objective Questions (10 Questions × 1 Mark = 10 Marks)
- SECTION B: Short Answer Questions (6 Questions × 3 Marks = 18 Marks)
- SECTION C: Long Detailed / Problem-Solving Questions (4 Questions or Numerical Problems × 5 Marks = 20 Marks)
- SECTION D: Conceptual Bonus Question (1 Question × 2 Marks = 2 Marks)`;
      } else {
        paperTitle = "Custom Mock Examination";
        totalMarks = "Custom Marks";
        duration = "Standard Exam Time";
        patternPrompt = `Custom Blueprint requested by student: "${patternSpec}". Strictly build the question paper matching these exact requirements and marks distribution.`;
      }

      const { context, sources } = await fetchRankedPineconeContext(
        `Exam syllabus, key topics, core definitions, formulas, and derivations from ${sourceFile}`,
        ownerId,
        10,
        sourceFile
      );

      if (!context) {
        return res.json({
          answer: `⚠️ Could not retrieve sufficient content from **${sourceFile}** to construct a valid exam paper. Make sure the file is indexed.`,
          type: "error"
        });
      }

      const prompt = `You are an elite University & Board Exam Paper Setter. Generate a realistic, professionally styled Model Question Paper based ONLY on the provided syllabus notes context.

TARGET SPECIFICATION:
Document: "${sourceFile}"
Exam Title: "${paperTitle}"
Marks: ${totalMarks}
Duration: ${duration}
${patternPrompt}

STRUCTURE YOUR OUTPUT INTO TWO DISTINCT PARTS:

PART 1: THE OFFICIAL QUESTION PAPER
Start with:
# 🏛️ MODEL QUESTION PAPER
**Subject / Document:** ${sourceFile}  
**Time Allowed:** ${duration} | **Maximum Marks:** ${totalMarks}  
**General Instructions:**
1. All questions are compulsory unless internal choice is specified.
2. Marks for each question are indicated against it in brackets, e.g. [1 Mark], [3 Marks], [5 Marks].
3. Write clean, legible answers. Show formulas and working where applicable.

Format each SECTION with clear headers, Question numbers (Q1, Q2, etc.), clear marks indicated.
Do NOT include any answers or hints in Part 1.

PART 2: COLLAPSIBLE MODEL ANSWER KEY & MARKING SCHEME
Wrap the entire answer key in HTML details tags exactly like this:
<details>
<summary><b>🔑 View Complete Model Answer Key & Step-by-Step Marking Scheme</b></summary>
<br/>

Provide the solution for EVERY question:
- Correct option and brief reason for MCQs.
- Exact bullet points, formulas, definitions, and keywords required for short/long answers.
- Clear step-by-step marking rubric (e.g. "+1 mark for formula, +2 marks for calculation, +1 mark for units").
</details>

Use crisp, high-standard academic terminology. Ensure the questions test both foundational knowledge and analytical depth.`;

      const aiResponse = await (paperChatModel || chatModel).invoke([
        ["system", "You are an expert exam setter. Create rigorous, high-quality exam papers with step-by-step solutions."],
        ["system", `Syllabus Context:\n${context}`],
        ["human", prompt]
      ]);

      return res.json({
        answer: aiResponse.content,
        sources,
        type: "sample_paper",
        paperMeta: {
          title: paperTitle,
          targetFile: sourceFile,
          totalMarks,
          duration,
        }
      });
    }
  },
  {
    name: "/viva",
    aliases: ["/oral", "/interview"],
    desc: "AI Examiner / Viva Voce practice [topic or concept]",
    args: "[topic]",
    modes: ["test", "study"],
    requiresAuth: true,
    handler: async ({ res, filename, activeFile, ownerId }) => {
      let topic = filename ? filename.trim() : null;
      let sourceFile = null;

      if (activeFile) {
        const file = await FileModel.findOne({ userId: ownerId, name: containsFilter(activeFile) });
        if (file) sourceFile = file.name;
      }
      if (!sourceFile) {
        const lastFile = await FileModel.findOne({ userId: ownerId }).sort({ uploadDate: -1 });
        if (lastFile) sourceFile = lastFile.name;
      }

      const query = topic ? `Viva questions and core conceptual depth on ${topic}` : `Core conceptual viva questions from ${sourceFile || "notes"}`;
      const { context, sources } = await fetchRankedPineconeContext(query, ownerId, 6, sourceFile);

      const prompt = `You are a strict, renowned Professor conducting an oral Viva Voce (conceptual oral examination) for a student.
Topic/Document: ${topic || sourceFile || "Study Notes"}

Generate ONE sharp, thought-provoking conceptual question based on the context that tests whether the student truly understands the underlying principles rather than just memorizing definitions.

FORMAT YOUR RESPONSE EXACTLY AS:
🎙️ **Viva Voce Examination**
**Document / Subject:** ${sourceFile || "Notes"} ${topic ? `— *${topic}*` : ""}  
**Examiner Question:**
> "[Your sharp conceptual question here]"

**Evaluation Criteria:** [3 to 5 Marks]  
**Examiner Guidance:** (A 1-sentence tip on what depth or perspective is expected in the student's answer)

👉 **How to respond:** *Type your answer directly below in the chat box. I will evaluate your response, award marks, point out missing key terms, and show you the ideal exam answer!*`;

      const aiResponse = await chatModel.invoke([
        ["system", "You are an expert academic examiner conducting a viva voce."],
        ["system", `Context:\n${context}`],
        ["human", prompt]
      ]);

      return res.json({
        answer: aiResponse.content,
        sources,
        type: "viva_question"
      });
    }
  },
  {
    name: "/study",
    aliases: [],
    desc: "Switch to Study Mode",
    args: "",
    modes: ["test"],
    requiresAuth: false,
    handler: async ({ res }) => {
      return res.json({
        answer: "Switched to **Study Mode**.",
        type: "mode_switch",
        targetMode: "study"
      });
    }
  },
  {
    name: "/test",
    aliases: [],
    desc: "Switch to Assessment Mode",
    args: "",
    modes: ["study"],
    requiresAuth: false,
    handler: async ({ res }) => {
      return res.json({
        answer: "Switched to **Assessment Mode**.",
        type: "mode_switch",
        targetMode: "test"
      });
    }
  },
  {
    name: "/reset",
    aliases: ["/clear"],
    desc: "Clear chat and session context",
    args: "",
    modes: ["study", "test", "research"],
    requiresAuth: false,
    handler: async ({ res }) => {
      return res.json({ answer: "Chat history and session context cleared.", type: "reset" });
    }
  }
];

function getCommandsForMode(mode) {
  const currentMode = mode || "study";
  return COMMANDS.filter((c) => c.modes.includes(currentMode));
}

function findCommand(cmdStr) {
  if (!cmdStr) return null;
  const cleanCmd = cmdStr.trim().toLowerCase();
  return COMMANDS.find(
    (c) => c.name === cleanCmd || (c.aliases && c.aliases.includes(cleanCmd))
  );
}

function getSerializableCommands() {
  return COMMANDS.map(({ name, aliases, desc, args, modes, requiresAuth }) => ({
    name,
    cmd: name,
    aliases,
    desc,
    args,
    modes,
    requiresAuth
  }));
}

module.exports = {
  COMMANDS,
  getCommandsForMode,
  findCommand,
  getSerializableCommands,
  fetchPineconeContext,
  getStructuredQuizModel
};
