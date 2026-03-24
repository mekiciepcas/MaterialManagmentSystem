const express = require('express');
const jwt = require('jsonwebtoken');
const { pool } = require('../config/db');
const { comparePassword } = require('../utils/password');
const { authenticate } = require('../middleware/auth');

const router = express.Router();

router.post('/login', async (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) {
    return res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'username ve password zorunludur.' },
    });
  }

  try {
    const result = await pool.query(
      `
        SELECT id, username, full_name AS "fullName", role, password_hash AS "passwordHash", is_active AS "isActive"
        FROM mms.users
        WHERE username = $1
        LIMIT 1
      `,
      [String(username).trim()],
    );

    if (!result.rows.length || !result.rows[0].isActive) {
      return res.status(401).json({
        error: { code: 'UNAUTHORIZED', message: 'Kullanıcı adı veya şifre hatalı.' },
      });
    }

    const user = result.rows[0];
    const ok = await comparePassword(password, user.passwordHash);
    if (!ok) {
      return res.status(401).json({
        error: { code: 'UNAUTHORIZED', message: 'Kullanıcı adı veya şifre hatalı.' },
      });
    }

    const token = jwt.sign(
      {
        id: user.id,
        username: user.username,
        fullName: user.fullName,
        role: user.role,
      },
      process.env.JWT_SECRET || 'mms-dev-secret',
      { expiresIn: process.env.JWT_EXPIRES_IN || '8h' },
    );

    return res.json({
      token,
      user: {
        id: user.id,
        username: user.username,
        fullName: user.fullName,
        role: user.role,
      },
    });
  } catch (err) {
    return res.status(500).json({
      error: { code: 'SERVER_ERROR', message: 'Giriş işlemi başarısız.' },
    });
  }
});

router.get('/me', authenticate, async (req, res) => {
  res.json({
    user: {
      id: req.user.id,
      username: req.user.username,
      fullName: req.user.fullName,
      role: req.user.role,
    },
  });
});

module.exports = router;
