// Set dummy environment variables before loading modules that validate keys
process.env.AZURE_CHAT_KEY = 'dummy_key';
process.env.AZURE_CHAT_INSTANCE = 'dummy_instance';
process.env.AZURE_CHAT_DEPLOYMENT = 'gpt-4o';
process.env.AZURE_CHAT_VERSION = '2024-12-01-preview';
process.env.AZURE_EMBEDDING_KEY = 'dummy_key';
process.env.AZURE_EMBEDDING_INSTANCE = 'dummy_instance';
process.env.AZURE_EMBEDDING_DEPLOYMENT = 'text-embedding-3-small';
process.env.AZURE_EMBEDDING_VERSION = '2024-02-01';
process.env.PINECONE_API_KEY = 'dummy_key';
process.env.PINECONE_INDEX = 'second-brain1';
process.env.JWT_SECRET = 'dummy_secret';

const test = require('node:test');
const assert = require('node:assert');
const { mock } = require('node:test');

// Mock Models
const ChatSession = require('../../models/ChatSession');
const FileModel = require('../../models/File');
const FlashcardModel = require('../../models/Flashcard');
const { chatModel, paperChatModel, embeddings } = require('../../services/aiService');
const { Pinecone } = require('@pinecone-database/pinecone');

test('Chat Router & RAG Controller Integration', async (t) => {
  await t.test('askChat should reject questions longer than 1000 characters with 400', async () => {
    const chatRouter = require('../../routes/chatRoutes');
    const askRoute = chatRouter.stack.find(layer => layer.route && layer.route.path === '/ask');
    const askHandler = askRoute.route.stack[askRoute.route.stack.length - 1].handle;

    let resStatus = 200;
    let resJsonData = null;

    const longQuestion = 'a'.repeat(1001);
    const req = {
      body: { question: longQuestion },
      ownerId: 'user123',
      user: { id: 'user123' }
    };

    const res = {
      status(code) { resStatus = code; return this; },
      json(data) { resJsonData = data; return this; }
    };

    await askHandler(req, res);

    assert.strictEqual(resStatus, 400);
    assert.strictEqual(resJsonData.code, 'QUESTION_TOO_LONG');
  });

  await t.test('askChat should return RAG answer and source references', async () => {
    // 1. Mock Database calls
    mock.method(ChatSession, 'findOne', async () => ({
      _id: 'fake_session_123',
      userId: 'mocked_user_id',
      chatHistory: [],
      save: async function() { return this; }
    }));
    
    mock.method(FileModel, 'findOne', async () => ({
      name: 'notes.pdf',
      userId: 'mocked_user_id',
    }));

    // 2. Mock Pinecone SDK describeIndex
    mock.method(Pinecone.prototype, 'describeIndex', async () => ({
      host: 'fake-pinecone-host.com'
    }));

    // 3. Mock Global Fetch (for Pinecone /query endpoint)
    mock.method(global, 'fetch', async () => ({
      json: async () => ({
        matches: [
          { score: 0.9, metadata: { source: 'notes.pdf', text: 'This is the context about standard deviation.' } }
        ]
      })
    }));

    // 4. Mock LangChain / Azure AI services
    mock.method(embeddings, 'embedQuery', async () => new Array(1536).fill(0));
    mock.method(chatModel, 'stream', async function* () {
      yield { content: 'Based on the context, standard deviation measures dispersion.' };
    });
    mock.method(chatModel, 'invoke', async () => ({
      content: 'standard deviation'
    }));

    // 5. Import chat routes
    const chatRouter = require('../../routes/chatRoutes');
    const askRoute = chatRouter.stack.find(layer => layer.route && layer.route.path === '/ask');
    
    // Extract the final askChat handler
    const askHandler = askRoute.route.stack[askRoute.route.stack.length - 1].handle;

    let resStatus = 200;
    let writtenChunks = '';

    const req = {
      body: {
        question: 'What is standard deviation?',
        mode: 'study',
        activeFile: 'notes.pdf'
      },
      ownerId: 'mocked_user_id',
      user: { id: 'mocked_user_id' }
    };

    const res = {
      headersSent: false,
      setHeader() { return this; },
      flushHeaders() { return this; },
      status(code) {
        resStatus = code;
        return this;
      },
      json(data) {
        writtenChunks = JSON.stringify(data);
        return this;
      },
      write(chunk) {
        this.headersSent = true;
        writtenChunks += chunk;
        return true;
      },
      end() {
        this.headersSent = true;
        return this;
      }
    };

    // Execute the controller handler logic
    await askHandler(req, res);

    assert.strictEqual(resStatus, 200);
    assert.ok(writtenChunks.includes('standard deviation measures dispersion'));
    
    // Restore mocked methods
    mock.restoreAll();
  });

  await t.test('askChat should block guests from /weak command with 401', async () => {
    const chatRouter = require('../../routes/chatRoutes');
    const askRoute = chatRouter.stack.find(layer => layer.route && layer.route.path === '/ask');
    const askHandler = askRoute.route.stack[askRoute.route.stack.length - 1].handle;

    let resStatus = 200;
    let resJsonData = null;

    const req = {
      body: { question: '/weak' },
      ownerId: 'guest:uuid-1234',
      user: null
    };

    const res = {
      status(code) { resStatus = code; return this; },
      json(data) { resJsonData = data; return this; }
    };

    await askHandler(req, res);

    assert.strictEqual(resStatus, 401);
    assert.strictEqual(resJsonData.code, 'AUTH_REQUIRED');
  });

  await t.test('askChat should allow guests to run /quiz command', async () => {
    mock.method(FileModel, 'findOne', async () => ({ name: 'notes.pdf', userId: 'guest:uuid-1234' }));
    mock.method(Pinecone.prototype, 'describeIndex', async () => ({ host: 'fake-pinecone-host.com' }));
    mock.method(global, 'fetch', async () => ({
      json: async () => ({ matches: [{ score: 0.9, metadata: { source: 'notes.pdf', text: 'Sample text.' } }] })
    }));
    mock.method(embeddings, 'embedQuery', async () => new Array(1536).fill(0));
    mock.method(chatModel, 'withStructuredOutput', () => ({
      invoke: async () => ({
        mcqs: [{ question: 'Q1?', options: ['A','B','C','D'], correct: 'A', explanation: 'exp' }]
      })
    }));

    const chatRouter = require('../../routes/chatRoutes');
    const askRoute = chatRouter.stack.find(layer => layer.route && layer.route.path === '/ask');
    const askHandler = askRoute.route.stack[askRoute.route.stack.length - 1].handle;

    let resStatus = 200;
    let resJsonData = null;

    const req = {
      body: { question: '/quiz' },
      ownerId: 'guest:uuid-1234',
      user: null
    };

    const res = {
      status(code) { resStatus = code; return this; },
      json(data) { resJsonData = data; return this; }
    };

    await askHandler(req, res);

    assert.strictEqual(resStatus, 200);
    assert.strictEqual(resJsonData.flashcards.length, 1);

    mock.restoreAll();
  });

  await t.test('askChat should attach _id to flashcards when a logged-in user runs /quiz', async () => {
    mock.method(FileModel, 'findOne', async () => ({ name: 'notes.pdf', userId: 'user-789' }));
    mock.method(Pinecone.prototype, 'describeIndex', async () => ({ host: 'fake-pinecone-host.com' }));
    mock.method(global, 'fetch', async () => ({
      json: async () => ({ matches: [{ score: 0.9, metadata: { source: 'notes.pdf', text: 'Sample text.' } }] })
    }));
    mock.method(embeddings, 'embedQuery', async () => new Array(1536).fill(0));
    mock.method(chatModel, 'withStructuredOutput', () => ({
      invoke: async () => ({
        mcqs: [{ question: 'What is photosynthesis?', options: ['A','B','C','D'], correct: 'A', explanation: 'Process of plants' }]
      })
    }));
    mock.method(FlashcardModel, 'insertMany', async (cardsToSave) => {
      return cardsToSave.map((c, i) => ({
        ...c,
        _id: `mock_saved_card_id_${i}`,
      }));
    });

    const chatRouter = require('../../routes/chatRoutes');
    const askRoute = chatRouter.stack.find(layer => layer.route && layer.route.path === '/ask');
    const askHandler = askRoute.route.stack[askRoute.route.stack.length - 1].handle;

    let resStatus = 200;
    let resJsonData = null;

    const req = {
      body: { question: '/quiz' },
      ownerId: 'user-789',
      user: { id: 'user-789' }
    };

    const res = {
      status(code) { resStatus = code; return this; },
      json(data) { resJsonData = data; return this; }
    };

    await askHandler(req, res);

    assert.strictEqual(resStatus, 200);
    assert.strictEqual(resJsonData.flashcards.length, 1);
    assert.strictEqual(resJsonData.flashcards[0]._id, 'mock_saved_card_id_0');

    mock.restoreAll();
  });

  await t.test('askChat should block guests from running expensive /sprint command with 401', async () => {
    const chatRouter = require('../../routes/chatRoutes');
    const askRoute = chatRouter.stack.find(layer => layer.route && layer.route.path === '/ask');
    const askHandler = askRoute.route.stack[askRoute.route.stack.length - 1].handle;

    let resStatus = 200;
    let resJsonData = null;

    const req = {
      body: { question: '/sprint 15' },
      ownerId: 'guest:uuid-1234',
      user: null
    };

    const res = {
      status(code) { resStatus = code; return this; },
      json(data) { resJsonData = data; return this; }
    };

    await askHandler(req, res);

    assert.strictEqual(resStatus, 401);
    assert.strictEqual(resJsonData.code, 'AUTH_REQUIRED');
  });

  await t.test('askChat should allow authenticated users to run /sprint with minutes argument', async () => {
    mock.method(FileModel, 'find', async () => [{ name: 'notes.pdf' }, { name: 'ch2.pdf' }]);
    mock.method(Pinecone.prototype, 'describeIndex', async () => ({ host: 'fake-pinecone-host.com' }));
    mock.method(global, 'fetch', async () => ({
      ok: true,
      json: async () => ({ matches: [{ score: 0.9, metadata: { source: 'notes.pdf', text: 'Sample text.' } }] })
    }));
    mock.method(embeddings, 'embedQuery', async () => new Array(1536).fill(0));
    mock.method(chatModel, 'withStructuredOutput', () => ({
      invoke: async () => ({
        mcqs: Array.from({ length: 8 }).map((_, i) => ({ question: `Q${i+1}?`, options: ['A','B','C','D'], correct: 'A', explanation: 'exp' }))
      })
    }));

    const DailyUsage = require('../../models/DailyUsage');
    const UserAnalytics = require('../../models/UserAnalytics');
    mock.method(DailyUsage, 'findOne', async () => null);
    mock.method(DailyUsage, 'findOneAndUpdate', async () => ({ quizCount: 1 }));
    mock.method(UserAnalytics, 'find', () => ({
      sort: () => ({
        limit: async () => []
      })
    }));
    mock.method(FlashcardModel, 'insertMany', async (cards) => cards.map((c, i) => ({ ...c, _id: `sprint_card_${i}` })));

    const chatRouter = require('../../routes/chatRoutes');
    const askRoute = chatRouter.stack.find(layer => layer.route && layer.route.path === '/ask');
    const askHandler = askRoute.route.stack[askRoute.route.stack.length - 1].handle;

    let resStatus = 200;
    let resJsonData = null;

    const req = {
      body: { question: '/sprint 15' },
      ownerId: 'user-auth-123',
      user: { id: 'user-auth-123' }
    };

    const res = {
      status(code) { resStatus = code; return this; },
      json(data) { resJsonData = data; return this; }
    };

    await askHandler(req, res);

    assert.strictEqual(resStatus, 200);
    assert.ok(resJsonData.answer.includes('15-Minute Timed Sprint'));
    assert.strictEqual(resJsonData.flashcards.length, 8);

    mock.restoreAll();
  });

  await t.test('exportAnkiFlashcards should return tab-separated .txt file format', async () => {
    mock.method(ChatSession, 'findOne', async () => ({
      _id: 'session123',
      userId: 'user123',
      flashcards: [
        { question: 'What is A?', correctAnswer: 'Answer A', topic: 'Topic A' },
        { question: 'What is B?', correctAnswer: 'Answer B', topic: 'Topic B' }
      ]
    }));

    const { exportAnkiFlashcards } = require('../../controllers/chatController');

    let headers = {};
    let sentBody = '';

    const req = {
      params: { sessionId: 'session123' },
      ownerId: 'user123',
      user: { id: 'user123' }
    };

    const res = {
      setHeader(k, v) { headers[k] = v; return this; },
      send(body) { sentBody = body; return this; }
    };

    await exportAnkiFlashcards(req, res);

    assert.strictEqual(headers['Content-Type'], 'text/plain; charset=utf-8');
    assert.ok(headers['Content-Disposition'].includes('study-deck.txt'));
    assert.ok(sentBody.includes('What is A?\tAnswer A\tTopic A'));
    assert.ok(sentBody.includes('What is B?\tAnswer B\tTopic B'));

    mock.restoreAll();
  });

  await t.test('askChat should query across multiple activeFiles when activeFiles array has >1 files', async () => {
    mock.method(FileModel, 'findOne', async (query) => {
      if (query.name && query.name.toString().includes('doc1')) return { name: 'doc1.pdf' };
      if (query.name && query.name.toString().includes('doc2')) return { name: 'doc2.pdf' };
      return null;
    });
    mock.method(Pinecone.prototype, 'describeIndex', async () => ({ host: 'fake-pinecone-host.com' }));
    mock.method(global, 'fetch', async () => ({
      ok: true,
      json: async () => ({ matches: [{ score: 0.9, metadata: { source: 'doc1.pdf', text: 'Content from doc.' } }] })
    }));
    mock.method(embeddings, 'embedQuery', async () => new Array(1536).fill(0));
    mock.method(chatModel, 'stream', async function* () {
      yield { content: 'Comparing doc1 and doc2...' };
    });

    const chatRouter = require('../../routes/chatRoutes');
    const askRoute = chatRouter.stack.find(layer => layer.route && layer.route.path === '/ask');
    const askHandler = askRoute.route.stack[askRoute.route.stack.length - 1].handle;

    let resStatus = 200;
    let writtenData = '';

    const req = {
      body: {
        question: 'How do doc1 and doc2 differ?',
        activeFiles: ['doc1.pdf', 'doc2.pdf'],
        mode: 'study'
      },
      ownerId: 'user123',
      user: { id: 'user123' }
    };

    const res = {
      headersSent: false,
      setHeader() { return this; },
      flushHeaders() { return this; },
      status(code) { resStatus = code; return this; },
      write(chunk) { this.headersSent = true; writtenData += chunk; return true; },
      end() { this.headersSent = true; return this; }
    };

    await askHandler(req, res);

    assert.strictEqual(resStatus, 200);
    assert.ok(writtenData.includes('Comparing doc1 and doc2'));

    mock.restoreAll();
  });

  await t.test('shareFlashcardDeck should return clean cards and shareText without SM-2 progress', async () => {
    mock.method(ChatSession, 'findOne', async () => ({
      _id: 'session123',
      userId: 'user123',
      title: 'Physics 101',
      flashcards: [
        { question: 'What is force?', correctAnswer: 'F = ma', explanation: 'Newton 2nd Law', topic: 'Physics', repetitions: 5, interval: 12, easeFactor: 2.5 }
      ]
    }));

    const { shareFlashcardDeck } = require('../../controllers/chatController');

    let resStatus = 200;
    let resJson = null;

    const req = {
      params: { sessionId: 'session123' },
      ownerId: 'user123',
      user: { id: 'user123' }
    };

    const res = {
      status(code) { resStatus = code; return this; },
      json(data) { resJson = data; return this; }
    };

    await shareFlashcardDeck(req, res);

    assert.strictEqual(resStatus, 200);
    assert.strictEqual(resJson.title, 'Physics 101 - Flashcard Deck');
    assert.strictEqual(resJson.flashcards.length, 1);
    assert.strictEqual(resJson.flashcards[0].repetitions, undefined); // SM-2 progress stripped
    assert.ok(resJson.shareText.includes('What is force?'));

    mock.restoreAll();
  });

  await t.test('askChat should allow running /paper command to generate sample exam paper', async () => {
    mock.method(FileModel, 'findOne', async () => ({ name: 'physics.pdf', userId: 'user123' }));
    mock.method(Pinecone.prototype, 'describeIndex', async () => ({ host: 'fake-pinecone-host.com' }));
    mock.method(global, 'fetch', async () => ({
      json: async () => ({
        matches: [
          { score: 0.9, metadata: { text: 'Newton laws of motion and conservation of momentum', source: 'physics.pdf' } }
        ]
      })
    }));
    mock.method(embeddings, 'embedQuery', async () => new Array(1536).fill(0));
    const paperResponse = {
      content: '# 🏛️ MODEL QUESTION PAPER\n**Subject:** physics.pdf\n**Time:** 45 Mins | **Max Marks:** 25 Marks\n\n<details><summary><b>🔑 View Complete Model Answer Key</b></summary>\nAns: F = ma\n</details>'
    };
    mock.method(chatModel, 'invoke', async () => paperResponse);
    if (paperChatModel) {
      mock.method(paperChatModel, 'invoke', async () => paperResponse);
    }

    const chatRouter = require('../../routes/chatRoutes');
    const askRoute = chatRouter.stack.find(layer => layer.route && layer.route.path === '/ask');
    const askHandler = askRoute.route.stack[askRoute.route.stack.length - 1].handle;

    let resStatus = 200;
    let resJson = null;

    const req = {
      body: { question: '/paper unit', activeFile: 'physics.pdf', mode: 'test' },
      ownerId: 'user123',
      user: { id: 'user123' }
    };

    const res = {
      status(code) { resStatus = code; return this; },
      json(data) { resJson = data; return this; }
    };

    await askHandler(req, res);

    assert.strictEqual(resStatus, 200);
    assert.strictEqual(resJson.type, 'sample_paper');
    assert.ok(resJson.answer.includes('MODEL QUESTION PAPER'));
    assert.ok(resJson.answer.includes('View Complete Model Answer Key'));
    assert.strictEqual(resJson.paperMeta.totalMarks, '25 Marks');

    mock.restoreAll();
  });

  await t.test('askChat should allow running /viva command to start oral viva voce examination', async () => {
    mock.method(FileModel, 'findOne', async () => ({ name: 'chemistry.pdf', userId: 'user123' }));
    mock.method(Pinecone.prototype, 'describeIndex', async () => ({ host: 'fake-pinecone-host.com' }));
    mock.method(global, 'fetch', async () => ({
      json: async () => ({
        matches: [
          { score: 0.9, metadata: { text: 'Chemical equilibrium and Le Chatelier principle', source: 'chemistry.pdf' } }
        ]
      })
    }));
    mock.method(embeddings, 'embedQuery', async () => new Array(1536).fill(0));
    mock.method(chatModel, 'invoke', async () => ({
      content: '🎙️ **Viva Voce Examination**\n**Examiner Question:**\n> "How does pressure change affect exothermic equilibrium?"\n\n**Evaluation Criteria:** [5 Marks]'
    }));

    const chatRouter = require('../../routes/chatRoutes');
    const askRoute = chatRouter.stack.find(layer => layer.route && layer.route.path === '/ask');
    const askHandler = askRoute.route.stack[askRoute.route.stack.length - 1].handle;

    let resStatus = 200;
    let resJson = null;

    const req = {
      body: { question: '/viva Equilibrium', activeFile: 'chemistry.pdf', mode: 'test' },
      ownerId: 'user123',
      user: { id: 'user123' }
    };

    const res = {
      status(code) { resStatus = code; return this; },
      json(data) { resJson = data; return this; }
    };

    await askHandler(req, res);

    assert.strictEqual(resStatus, 200);
    assert.strictEqual(resJson.type, 'viva_question');
    assert.ok(resJson.answer.includes('Viva Voce Examination'));
    assert.ok(resJson.answer.includes('exothermic equilibrium'));

    mock.restoreAll();
  });

  await t.test('askChat should block guests from running /paper command with 401 AUTH_REQUIRED', async () => {
    const chatRouter = require('../../routes/chatRoutes');
    const askRoute = chatRouter.stack.find(layer => layer.route && layer.route.path === '/ask');
    const askHandler = askRoute.route.stack[askRoute.route.stack.length - 1].handle;

    let resStatus = 200;
    let resJson = null;

    const req = {
      body: { question: '/paper unit', activeFile: 'physics.pdf', mode: 'test' },
      ownerId: 'guest:uuid-567',
      user: null
    };

    const res = {
      status(code) { resStatus = code; return this; },
      json(data) { resJson = data; return this; }
    };

    await askHandler(req, res);

    assert.strictEqual(resStatus, 401);
    assert.strictEqual(resJson.code, 'AUTH_REQUIRED');
  });

  await t.test('askChat should block guests from running /viva command with 401 AUTH_REQUIRED', async () => {
    const chatRouter = require('../../routes/chatRoutes');
    const askRoute = chatRouter.stack.find(layer => layer.route && layer.route.path === '/ask');
    const askHandler = askRoute.route.stack[askRoute.route.stack.length - 1].handle;

    let resStatus = 200;
    let resJson = null;

    const req = {
      body: { question: '/viva Equilibrium', activeFile: 'chemistry.pdf', mode: 'test' },
      ownerId: 'guest:uuid-567',
      user: null
    };

    const res = {
      status(code) { resStatus = code; return this; },
      json(data) { resJson = data; return this; }
    };

    await askHandler(req, res);

    assert.strictEqual(resStatus, 401);
    assert.strictEqual(resJson.code, 'AUTH_REQUIRED');
  });
});
