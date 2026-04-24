const express = require('express');
const pool = require('../db/pool');
const { authenticateToken } = require('../middleware/auth');
const upload = require('../middleware/upload');

const router = express.Router();

// Helper: build full image URLs
const buildImageUrl = (filename) => `${process.env.BASE_URL}/uploads/images/${filename}`;

// GET /api/posts/feed - Get feed (following + own posts)
router.get('/feed', authenticateToken, async (req, res) => {
  const { page = 1, limit = 20 } = req.query;
  const offset = (page - 1) * limit;

  try {
    const result = await pool.query(`
      SELECT p.*, 
             u.username, u.display_name, u.avatar_url,
             (SELECT COUNT(*) FROM likes l WHERE l.post_id = p.id AND l.user_id = $1) > 0 AS is_liked,
             COALESCE(json_agg(DISTINCT jsonb_build_object('id', pi.id, 'url', pi.image_url, 'order', pi.image_order)) 
               FILTER (WHERE pi.id IS NOT NULL), '[]') AS images
      FROM posts p
      JOIN users u ON p.user_id = u.id
      LEFT JOIN post_images pi ON pi.post_id = p.id
      WHERE p.user_id = $1 OR p.user_id IN (
        SELECT following_id FROM follows WHERE follower_id = $1
      )
      GROUP BY p.id, u.username, u.display_name, u.avatar_url
      ORDER BY p.created_at DESC
      LIMIT $2 OFFSET $3
    `, [req.user.id, limit, offset]);

    res.json({ success: true, posts: result.rows, page: parseInt(page), limit: parseInt(limit) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// GET /api/posts/explore - Get all posts (explore/discover)
router.get('/explore', authenticateToken, async (req, res) => {
  const { page = 1, limit = 20 } = req.query;
  const offset = (page - 1) * limit;

  try {
    const result = await pool.query(`
      SELECT p.*, 
             u.username, u.display_name, u.avatar_url,
             (SELECT COUNT(*) FROM likes l WHERE l.post_id = p.id AND l.user_id = $1) > 0 AS is_liked,
             COALESCE(json_agg(DISTINCT jsonb_build_object('id', pi.id, 'url', pi.image_url, 'order', pi.image_order)) 
               FILTER (WHERE pi.id IS NOT NULL), '[]') AS images
      FROM posts p
      JOIN users u ON p.user_id = u.id
      LEFT JOIN post_images pi ON pi.post_id = p.id
      GROUP BY p.id, u.username, u.display_name, u.avatar_url
      ORDER BY p.created_at DESC
      LIMIT $2 OFFSET $3
    `, [req.user.id, limit, offset]);

    res.json({ success: true, posts: result.rows, page: parseInt(page), limit: parseInt(limit) });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// GET /api/posts/user/:userId - Get user's posts
router.get('/user/:userId', authenticateToken, async (req, res) => {
  const { page = 1, limit = 20 } = req.query;
  const offset = (page - 1) * limit;

  try {
    const result = await pool.query(`
      SELECT p.*, 
             u.username, u.display_name, u.avatar_url,
             (SELECT COUNT(*) FROM likes l WHERE l.post_id = p.id AND l.user_id = $1) > 0 AS is_liked,
             COALESCE(json_agg(DISTINCT jsonb_build_object('id', pi.id, 'url', pi.image_url, 'order', pi.image_order)) 
               FILTER (WHERE pi.id IS NOT NULL), '[]') AS images
      FROM posts p
      JOIN users u ON p.user_id = u.id
      LEFT JOIN post_images pi ON pi.post_id = p.id
      WHERE p.user_id = $2
      GROUP BY p.id, u.username, u.display_name, u.avatar_url
      ORDER BY p.created_at DESC
      LIMIT $3 OFFSET $4
    `, [req.user.id, req.params.userId, limit, offset]);

    res.json({ success: true, posts: result.rows });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// POST /api/posts - Create post with optional images
router.post('/', authenticateToken, upload.array('images', 4), async (req, res) => {
  const { content } = req.body;

  if (!content || content.trim() === '') {
    return res.status(400).json({ success: false, message: 'Content is required' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const postResult = await client.query(
      'INSERT INTO posts (user_id, content) VALUES ($1, $2) RETURNING *',
      [req.user.id, content.trim()]
    );
    const post = postResult.rows[0];

    // Save images if any
    const images = [];
    if (req.files && req.files.length > 0) {
      for (let i = 0; i < req.files.length; i++) {
        const imgUrl = buildImageUrl(req.files[i].filename);
        const imgResult = await client.query(
          'INSERT INTO post_images (post_id, image_url, image_order) VALUES ($1, $2, $3) RETURNING *',
          [post.id, imgUrl, i]
        );
        images.push(imgResult.rows[0]);
      }
    }

    // Update user posts count
    await client.query('UPDATE users SET posts_count = posts_count + 1 WHERE id = $1', [req.user.id]);

    await client.query('COMMIT');

    // Get user info
    const userResult = await pool.query(
      'SELECT username, display_name, avatar_url FROM users WHERE id = $1',
      [req.user.id]
    );

    res.status(201).json({
      success: true,
      post: { ...post, images, ...userResult.rows[0], is_liked: false }
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error(err);
    res.status(500).json({ success: false, message: 'Server error' });
  } finally {
    client.release();
  }
});

// DELETE /api/posts/:id
router.delete('/:id', authenticateToken, async (req, res) => {
  try {
    const result = await pool.query(
      'DELETE FROM posts WHERE id = $1 AND user_id = $2 RETURNING id',
      [req.params.id, req.user.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Post not found or unauthorized' });
    }
    await pool.query('UPDATE users SET posts_count = posts_count - 1 WHERE id = $1', [req.user.id]);
    res.json({ success: true, message: 'Post deleted' });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// POST /api/posts/:id/like - Toggle like
router.post('/:id/like', authenticateToken, async (req, res) => {
  try {
    const existing = await pool.query(
      'SELECT id FROM likes WHERE user_id = $1 AND post_id = $2',
      [req.user.id, req.params.id]
    );

    let liked;
    if (existing.rows.length > 0) {
      await pool.query('DELETE FROM likes WHERE user_id = $1 AND post_id = $2', [req.user.id, req.params.id]);
      await pool.query('UPDATE posts SET likes_count = likes_count - 1 WHERE id = $1', [req.params.id]);
      liked = false;
    } else {
      await pool.query('INSERT INTO likes (user_id, post_id) VALUES ($1, $2)', [req.user.id, req.params.id]);
      await pool.query('UPDATE posts SET likes_count = likes_count + 1 WHERE id = $1', [req.params.id]);
      liked = true;
    }

    const post = await pool.query('SELECT likes_count FROM posts WHERE id = $1', [req.params.id]);
    res.json({ success: true, liked, likes_count: post.rows[0]?.likes_count || 0 });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// GET /api/posts/:id/comments
router.get('/:id/comments', authenticateToken, async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT c.*, u.username, u.display_name, u.avatar_url
      FROM comments c
      JOIN users u ON c.user_id = u.id
      WHERE c.post_id = $1
      ORDER BY c.created_at ASC
    `, [req.params.id]);
    res.json({ success: true, comments: result.rows });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// POST /api/posts/:id/comments
router.post('/:id/comments', authenticateToken, async (req, res) => {
  const { content } = req.body;
  if (!content || content.trim() === '') {
    return res.status(400).json({ success: false, message: 'Comment content required' });
  }

  try {
    const result = await pool.query(
      'INSERT INTO comments (post_id, user_id, content) VALUES ($1, $2, $3) RETURNING *',
      [req.params.id, req.user.id, content.trim()]
    );
    await pool.query('UPDATE posts SET comments_count = comments_count + 1 WHERE id = $1', [req.params.id]);

    const userResult = await pool.query(
      'SELECT username, display_name, avatar_url FROM users WHERE id = $1', [req.user.id]
    );

    res.status(201).json({
      success: true,
      comment: { ...result.rows[0], ...userResult.rows[0] }
    });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

module.exports = router;