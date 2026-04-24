const express = require('express');
const pool = require('../db/pool');
const { authenticateToken } = require('../middleware/auth');

const router = express.Router();

// GET /api/users/search?q=username
router.get('/search', authenticateToken, async (req, res) => {
  const { q } = req.query;
  if (!q) return res.json({ success: true, users: [] });

  try {
    const result = await pool.query(`
      SELECT id, username, display_name, avatar_url, bio, followers_count, following_count, posts_count,
             (SELECT COUNT(*) FROM follows WHERE follower_id = $1 AND following_id = u.id) > 0 AS is_following
      FROM users u
      WHERE username ILIKE $2 OR display_name ILIKE $2
      AND id != $1
      LIMIT 20
    `, [req.user.id, `%${q}%`]);

    res.json({ success: true, users: result.rows });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// GET /api/users/:id - Get user profile
router.get('/:id', authenticateToken, async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT id, username, display_name, avatar_url, bio, followers_count, following_count, posts_count, created_at,
             (SELECT COUNT(*) FROM follows WHERE follower_id = $1 AND following_id = u.id) > 0 AS is_following
      FROM users u WHERE id = $2
    `, [req.user.id, req.params.id]);

    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }
    res.json({ success: true, user: result.rows[0] });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// POST /api/users/:id/follow - Toggle follow
router.post('/:id/follow', authenticateToken, async (req, res) => {
  const targetId = req.params.id;
  if (targetId === req.user.id) {
    return res.status(400).json({ success: false, message: 'Cannot follow yourself' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const existing = await client.query(
      'SELECT id FROM follows WHERE follower_id = $1 AND following_id = $2',
      [req.user.id, targetId]
    );

    let following;
    if (existing.rows.length > 0) {
      await client.query('DELETE FROM follows WHERE follower_id = $1 AND following_id = $2', [req.user.id, targetId]);
      await client.query('UPDATE users SET followers_count = followers_count - 1 WHERE id = $1', [targetId]);
      await client.query('UPDATE users SET following_count = following_count - 1 WHERE id = $1', [req.user.id]);
      following = false;
    } else {
      await client.query('INSERT INTO follows (follower_id, following_id) VALUES ($1, $2)', [req.user.id, targetId]);
      await client.query('UPDATE users SET followers_count = followers_count + 1 WHERE id = $1', [targetId]);
      await client.query('UPDATE users SET following_count = following_count + 1 WHERE id = $1', [req.user.id]);
      following = true;
    }

    await client.query('COMMIT');

    const userResult = await pool.query(
      'SELECT followers_count FROM users WHERE id = $1', [targetId]
    );

    res.json({ success: true, following, followers_count: userResult.rows[0]?.followers_count || 0 });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ success: false, message: 'Server error' });
  } finally {
    client.release();
  }
});

// GET /api/users/:id/followers
router.get('/:id/followers', authenticateToken, async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT u.id, u.username, u.display_name, u.avatar_url, u.bio,
             (SELECT COUNT(*) FROM follows WHERE follower_id = $1 AND following_id = u.id) > 0 AS is_following
      FROM follows f
      JOIN users u ON f.follower_id = u.id
      WHERE f.following_id = $2
      ORDER BY f.created_at DESC
    `, [req.user.id, req.params.id]);

    res.json({ success: true, users: result.rows });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// GET /api/users/:id/following
router.get('/:id/following', authenticateToken, async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT u.id, u.username, u.display_name, u.avatar_url, u.bio,
             (SELECT COUNT(*) FROM follows WHERE follower_id = $1 AND following_id = u.id) > 0 AS is_following
      FROM follows f
      JOIN users u ON f.following_id = u.id
      WHERE f.follower_id = $2
      ORDER BY f.created_at DESC
    `, [req.user.id, req.params.id]);

    res.json({ success: true, users: result.rows });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

module.exports = router;