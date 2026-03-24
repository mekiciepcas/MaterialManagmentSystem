const bcrypt = require('bcryptjs');

async function comparePassword(plainPassword, hash) {
  return bcrypt.compare(String(plainPassword || ''), String(hash || ''));
}

async function hashPassword(plainPassword) {
  return bcrypt.hash(String(plainPassword || ''), 10);
}

module.exports = {
  comparePassword,
  hashPassword,
};
