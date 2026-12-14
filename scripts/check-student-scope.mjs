#!/usr/bin/env node
// Vérifie le refus par défaut des rôles futurs : ne crée pas encore de compte étudiant.
import assert from 'node:assert/strict';
import { parentScope } from '../server/helpers.js';
import { redactStudent } from '../server/privacy.js';

assert.deepEqual(parentScope({ role: 'parent', id: 'parent-test' }), { sql: 's.guardian_user_id = ?', params: ['parent-test'] });
assert.deepEqual(parentScope({ role: 'parent', id: 'parent-test' }, 'pupil'), { sql: 'pupil.guardian_user_id = ?', params: ['parent-test'] });
for (const role of ['admin', 'teacher', 'staff']) assert.equal(parentScope({ role }).sql, '1 = 1');
for (const user of [null, undefined, {}, { role: 'parent' }, { role: 'student', id: 'student-test' }, { role: 'unexpected' }]) {
  assert.deepEqual(parentScope(user), { sql: '1 = 0', params: [] });
}
const studentContact = { id: 's1', studentEmail: 'private@example.test', student_email: 'private@example.test' };
assert.equal(redactStudent({ role: 'admin' }, studentContact).studentEmail, 'private@example.test');
for (const role of ['parent', 'teacher', 'staff', 'student', 'unexpected']) {
  const redacted = redactStudent({ role }, studentContact);
  if (role === 'teacher') {
    assert.equal(redacted.studentEmail, null);
    assert.equal(redacted.student_email, null);
  } else {
    assert.equal('studentEmail' in redacted, false, `${role} ne doit pas recevoir le champ camelCase`);
    assert.equal('student_email' in redacted, false, `${role} ne doit pas recevoir le champ snake_case`);
  }
}
console.log('✓ Rôles inconnus refusés ; e-mail étudiant visible uniquement à la direction.');
