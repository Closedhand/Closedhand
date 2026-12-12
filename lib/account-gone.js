// lib/account-gone.js: whether the database refused a write because the
// account it belongs to was deleted (migrations/106: every table's user_id
// points at the profile). Work already under way when someone deletes their
// account meets this; it is said once, as what it is, never as a raw error.
function accountGone(error) {
  // Or its settings were looked for and its profile was not there
  // (lib/settings-patch.js marks that error gone).
  if (error?.gone === true) return true;
  return /violates foreign key constraint "[^"]*user_id/.test(error?.message || "");
}

module.exports = { accountGone };
