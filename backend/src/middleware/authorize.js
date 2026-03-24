function requireRoles(...allowedRoles) {
  return (req, res, next) => {
    const userRole = req.user?.role;
    if (!userRole || !allowedRoles.includes(userRole)) {
      return res.status(403).json({
        error: { code: 'FORBIDDEN', message: 'Bu işlem için yetkiniz bulunmuyor.' },
      });
    }
    return next();
  };
}

module.exports = {
  requireRoles,
};
