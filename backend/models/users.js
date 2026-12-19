import db from "../config/db.js";

class User {
  static findByEmail(email, callback) {
    db.query("SELECT * FROM users WHERE email = ?", [email], callback);
  }

  static findById(id, callback) {
    db.query("SELECT * FROM users WHERE id = ?", [id], callback);
  }

  static create({ ten, email, matKhau, role = "user" }, callback) {
    db.query(
      "INSERT INTO users (ten, email, matKhau, role, sdt) VALUES (?, ?, ?, ?, ?)",
      [ten, email, matKhau, role, ""], // sdt để trống hoặc có thể thêm vào params
      callback
    );
  }

  static getAll(callback) {
    db.query("SELECT id, ten, email, role, status FROM users ORDER BY id ASC", callback);
  }


  // ================== [MỚI] THÊM HÀM SET DEFAULT ADDRESS ==================
  static setDefaultAddress(userId, addressId, callback) {
    // Confirm ownership before changing any of the current user's addresses.
    const sqlOwnership = "SELECT maDiaChi FROM DiaChi WHERE maDiaChi = ? AND id = ?";
    db.query(sqlOwnership, [addressId, userId], (ownershipError, rows) => {
      if (ownershipError) return callback(ownershipError);
      if (!rows.length) return callback(null, { affectedRows: 0 });

    // Reset default flags only after confirming the requested address belongs to the user.
    const sqlReset = "UPDATE DiaChi SET macDinh = 0 WHERE id = ?";
    db.query(sqlReset, [userId], (err) => {
        if (err) return callback(err);
        const sqlSet = "UPDATE DiaChi SET macDinh = 1 WHERE maDiaChi = ? AND id = ?";
        db.query(sqlSet, [addressId, userId], callback);
    });
    });
  }
}

export default User;
