import { Router } from 'express';
import { z } from 'zod';
import { all, get, run, now, uid } from '../db.js';
import {
  parseBody, asyncHandler, notFound, forbidden, badRequest, conflict, parentScope, schoolScope, schoolIdOf,
} from '../helpers.js';
import { notifyStudent } from '../notify.js';
import { userHasStaffPermission } from '../roles.js';
import { attachMedia, mediaOf, mediaRow, parseMediaUpload, removeMedia, saveMedia, sendMedia } from '../schoolMedia.js';

const router = Router();

function requireLibraryManager(user) {
  if (!userHasStaffPermission(user, 'library.manage')) {
    throw forbidden('Votre rôle ne permet pas de gérer le catalogue ou les emprunts.');
  }
}

/* -------------------------------- Ouvrages ------------------------------- */

const bookSchema = z.object({
  title: z.string().min(2, 'Titre requis.').max(180),
  author: z.string().max(120).nullable().optional(),
  isbn: z.string().max(40).nullable().optional(),
  category: z.string().max(60).nullable().optional(),
  copiesTotal: z.coerce.number().int().min(1, 'Au moins un exemplaire.').max(500).default(1),
  shelf: z.string().max(30).nullable().optional(),
});

router.get('/books', asyncHandler(async (req, res) => {
  if (req.user.role === 'parent') throw forbidden();
  const { search = '', category = '', availability = '' } = req.query;
  const school = schoolScope(req.user, 'b');
  const filters = [school.sql];
  const params = [...school.params];
  if (search) {
    filters.push('(b.title LIKE ? OR b.author LIKE ? OR b.isbn LIKE ?)');
    params.push(`%${search}%`, `%${search}%`, `%${search}%`);
  }
  if (category) { filters.push('b.category = ?'); params.push(category); }
  if (availability === 'disponible') filters.push('b.copies_available > 0');
  if (availability === 'epuise') filters.push('b.copies_available = 0');

  const items = all(
    `SELECT b.id, b.title, b.author, b.isbn, b.category, b.copies_total AS copiesTotal,
            b.copies_available AS copiesAvailable, b.shelf, b.created_at AS createdAt,
            (SELECT COUNT(*) FROM loans l WHERE l.book_id = b.id AND l.status <> 'rendu') AS activeLoans
       FROM books b WHERE ${filters.join(' AND ')}
      ORDER BY b.title COLLATE NOCASE`,
    ...params,
  );

  const categories = all(`SELECT DISTINCT b.category FROM books b WHERE b.category IS NOT NULL AND ${schoolScope(req.user, 'b').sql} ORDER BY b.category`, ...schoolScope(req.user, 'b').params)
    .map((row) => row.category);

  attachMedia(items, { ownerKind: 'book', schoolId: schoolIdOf(req.user), basePath: '/api/library/books' });

  res.json({
    items,
    categories,
    stats: {
      total: items.length,
      copies: items.reduce((sum, book) => sum + book.copiesTotal, 0),
      disponibles: items.reduce((sum, book) => sum + book.copiesAvailable, 0),
      emprunts: items.reduce((sum, book) => sum + book.activeLoans, 0),
    },
  });
}));

router.post('/books', asyncHandler(async (req, res) => {
  requireLibraryManager(req.user);
  const data = parseBody(bookSchema, req.body);
  const id = uid('bok');
  const ts = now();
  run(
    `INSERT INTO books (id, title, author, isbn, category, copies_total, copies_available, shelf, school_id,
       created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, data.title, data.author ?? null, data.isbn ?? null, data.category ?? null,
    data.copiesTotal, data.copiesTotal, data.shelf ?? null, schoolIdOf(req.user), ts, ts,
  );
  res.status(201).json({ book: get('SELECT * FROM books WHERE id = ?', id) });
}));

function bookInSchool(req) {
  const school = schoolScope(req.user, 'b');
  const book = get(`SELECT b.id FROM books b WHERE b.id = ? AND ${school.sql}`, req.params.id, ...school.params);
  if (!book) throw notFound('Ouvrage introuvable.');
  return book;
}

// Couverture et supports d'un ouvrage (fichiers joints à la fiche).
router.post('/books/:id/media', asyncHandler(async (req, res) => {
  requireLibraryManager(req.user);
  const book = bookInSchool(req);
  const upload = parseMediaUpload(req.body);
  saveMedia({ ownerKind: 'book', ownerId: book.id, schoolId: schoolIdOf(req.user), userId: req.user.id, upload });
  res.status(201).json(mediaOf({ ownerKind: 'book', ownerId: book.id, schoolId: schoolIdOf(req.user), basePath: '/api/library/books' }));
}));

router.delete('/books/:id/media/:mediaId', asyncHandler(async (req, res) => {
  requireLibraryManager(req.user);
  const book = bookInSchool(req);
  removeMedia({ ownerKind: 'book', ownerId: book.id, schoolId: schoolIdOf(req.user), mediaId: req.params.mediaId });
  res.json(mediaOf({ ownerKind: 'book', ownerId: book.id, schoolId: schoolIdOf(req.user), basePath: '/api/library/books' }));
}));

router.get('/books/:id/media/:mediaId', asyncHandler(async (req, res) => {
  if (req.user.role === 'parent') throw forbidden();
  const book = bookInSchool(req);
  const row = mediaRow({ ownerKind: 'book', ownerId: book.id, schoolId: schoolIdOf(req.user), mediaId: req.params.mediaId });
  if (!row) throw notFound('Fichier introuvable.');
  sendMedia(res, row);
}));

router.patch('/books/:id', asyncHandler(async (req, res) => {
  requireLibraryManager(req.user);
  const school = schoolScope(req.user, 'b');
  const existing = get(`SELECT * FROM books b WHERE b.id = ? AND ${school.sql}`, req.params.id, ...school.params);
  if (!existing) throw notFound('Ouvrage introuvable.');
  const data = parseBody(bookSchema.partial(), req.body);
  const fields = [];
  const params = [];
  for (const [key, column] of Object.entries({
    title: 'title', author: 'author', isbn: 'isbn', category: 'category', shelf: 'shelf',
  })) {
    if (data[key] !== undefined) { fields.push(`${column} = ?`); params.push(data[key] ?? null); }
  }
  if (data.copiesTotal !== undefined) {
    const onLoan = existing.copies_total - existing.copies_available;
    if (data.copiesTotal < onLoan) {
      throw badRequest(`Impossible : ${onLoan} exemplaire(s) sont actuellement empruntés.`);
    }
    fields.push('copies_total = ?');
    params.push(data.copiesTotal);
    fields.push('copies_available = ?');
    params.push(data.copiesTotal - onLoan);
  }
  if (!fields.length) throw badRequest('Aucune modification fournie.');
  fields.push('updated_at = ?');
  params.push(now(), req.params.id);
  run(`UPDATE books SET ${fields.join(', ')} WHERE id = ?`, ...params);
  res.json({ book: get('SELECT * FROM books WHERE id = ?', req.params.id) });
}));

router.delete('/books/:id', asyncHandler(async (req, res) => {
  requireLibraryManager(req.user);
  const school = schoolScope(req.user, 'b');
  if (!get(`SELECT id FROM books b WHERE b.id = ? AND ${school.sql}`, req.params.id, ...school.params)) {
    throw notFound('Ouvrage introuvable.');
  }
  const active = get("SELECT COUNT(*) AS c FROM loans WHERE book_id = ? AND status <> 'rendu'", req.params.id).c;
  if (active > 0) throw conflict(`${active} emprunt(s) en cours sur cet ouvrage.`);
  run('DELETE FROM books WHERE id = ?', req.params.id);
  run("DELETE FROM school_media WHERE school_id = ? AND owner_kind = 'book' AND owner_id = ?", schoolIdOf(req.user), req.params.id);
  res.json({ ok: true });
}));

/* --------------------------------- Prêts --------------------------------- */

const loanSchema = z.object({
  bookId: z.string().min(1, 'Ouvrage requis.'),
  studentId: z.string().min(1, 'Emprunteur requis.'),
  dueAt: z.string().min(8, "Date de retour requise.").max(30),
});

const LOAN_SELECT = `SELECT l.id, l.book_id AS bookId, l.student_id AS studentId,
       l.loaned_at AS loanedAt, l.due_at AS dueAt, l.returned_at AS returnedAt, l.status,
       b.title AS bookTitle, b.author AS bookAuthor,
       s.first_name AS firstName, s.last_name AS lastName, s.matricule,
       s.first_name || ' ' || s.last_name AS studentName,
       c.name AS className, p.name AS programName
  FROM loans l
  JOIN books b ON b.id = l.book_id
  JOIN students s ON s.id = l.student_id
  LEFT JOIN classes c ON c.id = s.class_id
  LEFT JOIN programs p ON p.id = s.program_id`;

router.get('/loans', asyncHandler(async (req, res) => {
  if (req.user.role === 'parent') throw forbidden();
  const { search = '', status = '' } = req.query;
  const school = schoolScope(req.user, 'l');
  const filters = [school.sql];
  const params = [...school.params];
  if (search) {
    filters.push('(b.title LIKE ? OR s.first_name LIKE ? OR s.last_name LIKE ? OR s.matricule LIKE ?)');
    params.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`);
  }
  if (status) { filters.push('l.status = ?'); params.push(status); }

  const items = all(
    `${LOAN_SELECT} WHERE ${filters.join(' AND ')}
      ORDER BY CASE l.status WHEN 'retard' THEN 0 WHEN 'en_cours' THEN 1 ELSE 2 END, l.due_at`,
    ...params,
  );

  const today = new Date().toISOString().slice(0, 10);
  const enriched = items.map((loan) => ({
    ...loan,
    late: loan.status !== 'rendu' && loan.dueAt < today,
  }));

  res.json({
    items: enriched,
    stats: {
      total: items.length,
      enCours: items.filter((loan) => loan.status === 'en_cours').length,
      retards: items.filter((loan) => loan.status === 'retard').length,
      rendus: items.filter((loan) => loan.status === 'rendu').length,
    },
  });
}));

router.post('/loans', asyncHandler(async (req, res) => {
  requireLibraryManager(req.user);
  const data = parseBody(loanSchema, req.body);
  const school = schoolScope(req.user, 'b');
  const book = get(`SELECT * FROM books b WHERE b.id = ? AND ${school.sql}`, data.bookId, ...school.params);
  if (!book) throw badRequest('Ouvrage introuvable.');
  if (book.copies_available < 1) throw conflict('Aucun exemplaire disponible pour cet ouvrage.');
  const stuScope = schoolScope(req.user);
  if (!get(`SELECT id FROM students s WHERE s.id = ? AND ${stuScope.sql}`, data.studentId, ...stuScope.params)) {
    throw badRequest('Emprunteur introuvable.');
  }

  const id = uid('lon');
  const ts = now();
  run(
    `INSERT INTO loans (id, book_id, student_id, loaned_at, due_at, returned_at, status, school_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, NULL, 'en_cours', ?, ?, ?)`,
    id, data.bookId, data.studentId, ts, data.dueAt, schoolIdOf(req.user), ts, ts,
  );
  run('UPDATE books SET copies_available = copies_available - 1, updated_at = ? WHERE id = ?', ts, data.bookId);
  void notifyStudent(data.studentId, {
    kind: 'bibliotheque',
    title: `Emprunt : ${book.title}`,
    body: `L'ouvrage « ${book.title} »${book.author ? ` de ${book.author}` : ''} a été emprunté à la bibliothèque. `
      + `Retour prévu le ${String(data.dueAt).slice(0, 10)}.`,
    link: '/app/bibliotheque',
  });
  res.status(201).json({ loan: get(`${LOAN_SELECT} WHERE l.id = ?`, id) });
}));

router.patch('/loans/:id', asyncHandler(async (req, res) => {
  requireLibraryManager(req.user);
  const school = schoolScope(req.user, 'l');
  const loan = get(`SELECT * FROM loans l WHERE l.id = ? AND ${school.sql}`, req.params.id, ...school.params);
  if (!loan) throw notFound('Emprunt introuvable.');
  const data = parseBody(z.object({
    status: z.enum(['en_cours', 'rendu', 'retard']),
  }), req.body);
  const ts = now();
  if (data.status === 'rendu') {
    if (loan.status !== 'rendu') {
      run('UPDATE books SET copies_available = MIN(copies_total, copies_available + 1), updated_at = ? WHERE id = ?', ts, loan.book_id);
    }
    run("UPDATE loans SET status = 'rendu', returned_at = ?, updated_at = ? WHERE id = ?", ts, ts, loan.id);
  } else {
    if (loan.status === 'rendu') {
      run('UPDATE books SET copies_available = MAX(0, copies_available - 1), updated_at = ? WHERE id = ?', ts, loan.book_id);
    }
    run('UPDATE loans SET status = ?, returned_at = NULL, updated_at = ? WHERE id = ?', data.status, ts, loan.id);
  }
  const book = get('SELECT title FROM books WHERE id = ?', loan.book_id);
  const title = book?.title ?? 'un ouvrage';
  if (data.status === 'rendu') {
    void notifyStudent(loan.student_id, {
      kind: 'bibliotheque',
      title: 'Ouvrage rendu',
      body: `L'ouvrage « ${title} » a bien été rendu à la bibliothèque. Merci !`,
      link: '/app/bibliotheque',
    });
  } else if (data.status === 'retard') {
    void notifyStudent(loan.student_id, {
      kind: 'bibliotheque',
      title: `Ouvrage en retard : ${title}`,
      body: `L'ouvrage « ${title} » n'a pas été rendu à la date prévue. Merci de le rapporter au plus vite.`,
      sms: `School Net : ouvrage "${title}" en retard de retour.`,
      link: '/app/bibliotheque',
    });
  }
  res.json({ loan: get(`${LOAN_SELECT} WHERE l.id = ?`, req.params.id) });
}));

router.delete('/loans/:id', asyncHandler(async (req, res) => {
  requireLibraryManager(req.user);
  const school = schoolScope(req.user, 'l');
  const loan = get(`SELECT * FROM loans l WHERE l.id = ? AND ${school.sql}`, req.params.id, ...school.params);
  if (!loan) throw notFound('Emprunt introuvable.');
  if (loan.status !== 'rendu') {
    run('UPDATE books SET copies_available = MIN(copies_total, copies_available + 1) WHERE id = ?', loan.book_id);
  }
  run('DELETE FROM loans WHERE id = ?', loan.id);
  res.json({ ok: true });
}));

/* ---------------------- Emprunts de l'élève connecté --------------------- */

router.get('/mes-emprunts', asyncHandler(async (req, res) => {
  const scope = parentScope(req.user);
  const school = schoolScope(req.user, 'l');
  const items = all(
    `${LOAN_SELECT} WHERE ${scope.sql} AND ${school.sql} ORDER BY l.due_at DESC`,
    ...scope.params, ...school.params,
  );
  res.json({ items });
}));

export default router;
