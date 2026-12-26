import test from 'node:test';
import assert from 'node:assert/strict';
import { handlePublicForm } from '../src/public-forms.js';

test('public feedback tells the chair only when an email was left, and a mail failure never loses the response', async () => {
  const rows = [], sent = [];
  let fail = false;
  const deps = {
    sheets: { getValues: async () => [['Received']], appendValues: async (...a) => { rows.push(a[3][0]); }, updateValues: async () => {} },
    sendEmail: async (m) => { if (fail) throw new Error('quota'); sent.push(m); },
  };
  const post = async (o) => (await handlePublicForm(new Request('https://apwann.org/api/public/feedback', {
    method: 'POST', body: JSON.stringify({ overall: 5, comment: 'Great talk', el: 5000, ...o }),
  }), { CHAIR_EMAIL: 'chair@apwa.test', FEEDBACK_CC_EMAIL: 'admin@apwa.test' }, null, deps)).status;

  assert.equal(await post({ name: 'Ann' }), 200);
  assert.equal(sent.length, 0);
  assert.equal(await post({ name: 'Ann', email: 'Ann@X.com' }), 200);
  assert.deepEqual([sent[0].to, sent[0].cc, sent[0].replyTo, sent[0].subject], ['chair@apwa.test', 'admin@apwa.test', 'ann@x.com', 'Luncheon feedback from Ann']);
  fail = true;
  assert.equal(await post({ email: 'bob@x.com' }), 200);
  assert.equal(rows.length, 3);
});
