const test = require('node:test');
const assert = require('node:assert');
const { mock } = require('node:test');

// Mock User Model and jwt/bcrypt
const User = require('../../models/User');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

test('Auth Routes Logic Integration', async (t) => {
  const mockUser = {
    _id: 'mocked_id_123',
    name: 'Soham',
    email: 'soham@example.com',
    password: 'hashed_password_abc',
  };

  await t.test('Login logic with valid user should return token and user details', async () => {
    // Mock User.findOne to return our mock user
    mock.method(User, 'findOne', async () => mockUser);
    // Mock bcrypt.compare to return true
    mock.method(bcrypt, 'compare', async () => true);
    // Mock jwt.sign to return a fake token
    mock.method(jwt, 'sign', () => 'fake_jwt_token_xyz');

    // Import the router and execute handler logic
    const authRouter = require('../../routes/auth');
    
    // Find the login handler function
    const loginRoute = authRouter.stack.find(layer => layer.route && layer.route.path === '/login');
    const loginHandler = loginRoute.route.stack[loginRoute.route.stack.length - 1].handle;

    let resStatus = 200;
    let resJsonData = null;

    const req = {
      body: {
        email: 'soham@example.com',
        password: 'password123',
      },
      ip: '127.0.0.1'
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
    await loginHandler(req, res);

    assert.strictEqual(resStatus, 200);
    assert.strictEqual(resJsonData.token, 'fake_jwt_token_xyz');
    assert.strictEqual(resJsonData.user.name, 'Soham');
    assert.strictEqual(resJsonData.user.email, 'soham@example.com');

    // Restore mocked methods
    mock.restoreAll();
  });

  await t.test('Login logic with invalid credentials should return 400', async () => {
    mock.method(User, 'findOne', async () => mockUser);
    mock.method(bcrypt, 'compare', async () => false); // Invalid password match

    const authRouter = require('../../routes/auth');
    const loginRoute = authRouter.stack.find(layer => layer.route && layer.route.path === '/login');
    const loginHandler = loginRoute.route.stack[loginRoute.route.stack.length - 1].handle;

    let resStatus = 200;
    let resJsonData = null;

    const req = {
      body: {
        email: 'soham@example.com',
        password: 'wrong_password',
      },
      ip: '127.0.0.1'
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

    await loginHandler(req, res);

    assert.strictEqual(resStatus, 400);
    assert.strictEqual(resJsonData.error, 'Invalid credentials!');

    mock.restoreAll();
  });
});
