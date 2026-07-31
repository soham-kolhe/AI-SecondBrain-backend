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
const { chatModel, embeddings } = require('../../services/aiService');
const { Pinecone } = require('@pinecone-database/pinecone');

test('Chat Router & RAG Controller Integration', async (t) => {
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
    mock.method(chatModel, 'invoke', async () => ({
      content: 'Based on the context, standard deviation measures dispersion.'
    }));

    // 5. Import chat routes
    const chatRouter = require('../../routes/chatRoutes');
    const askRoute = chatRouter.stack.find(layer => layer.route && layer.route.path === '/ask');
    
    // Extract the final askChat handler
    const askHandler = askRoute.route.stack[askRoute.route.stack.length - 1].handle;

    let resStatus = 200;
    let resJsonData = null;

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
      status(code) {
        resStatus = code;
        return this;
      },
      json(data) {
        resJsonData = data;
        return this;
      }
    };

    // Execute the controller handler logic
    await askHandler(req, res);

    assert.strictEqual(resStatus, 200);
    assert.ok(resJsonData.answer.includes('standard deviation measures dispersion'));
    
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
    mock.method(chatModel, 'invoke', async () => ({
      content: JSON.stringify({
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
});
