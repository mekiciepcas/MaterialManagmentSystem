const jwt = require('jsonwebtoken');

function authenticate(req, res, next) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;

  if (!token) {
    return res.status(401).json({
      error: { code: 'UNAUTHORIZED', message: 'Yetkilendirme tokenı bulunamadı.' },
    });
  }

  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET || 'mms-dev-secret');
    req.user = {
      id: payload.id,
      username: payload.username,
      fullName: payload.fullName,
      role: payload.role,
    };
    return next();
  } catch (err) {
    return res.status(401).json({
      error: { code: 'UNAUTHORIZED', message: 'Token geçersiz veya süresi dolmuş.' },
    });
  }
}

module.exports = { authenticate };
