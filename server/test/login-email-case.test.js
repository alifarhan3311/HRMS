const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcrypt');

process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'test-secret';

const Employee = require('../src/modules/employees/employees.model');
const Session = require('../src/modules/auth/auth.model');
const loginService = require('../src/modules/auth/login.service');
const { createSchema } = require('../src/modules/employees/employees.validation');

function chain(result) {
  const q = {
    select: () => q,
    populate: () => q,
    limit: () => q,
    then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
  };
  return q;
}

async function makeEmployee(email) {
  return {
    _id: '507f1f77bcf86cd799439011', email, status: 'active', role: 'employee',
    fullName: 'Ali', companyId: 'c1', passwordHash: await bcrypt.hash('Secret123', 4),
  };
}

function mockSession(t) {
  t.mock.method(Session, 'create', async (d) => ({ _id: '507f1f77bcf86cd799439099', ...d }));
}

test('login finds a lowercase-stored account whatever case the user types', async (t) => {
  const emp = await makeEmployee('ali@x.com');
  const seen = [];
  t.mock.method(Employee, 'findOne', (filter) => { seen.push(filter); return chain(filter.email === 'ali@x.com' ? emp : null); });
  t.mock.method(Employee, 'find', () => chain([]));
  mockSession(t);
  for (const typed of ['Ali@X.com', 'ALI@X.COM', '  ali@x.com ']) {
    const res = await loginService.login({ email: typed, password: 'Secret123' });
    assert.equal(res.user.fullName, 'Ali');
  }
  assert.ok(seen.every((f) => f.email === 'ali@x.com'));
});

test('login falls back to a case-insensitive match for older mixed-case records', async (t) => {
  const emp = await makeEmployee('Ali@X.com');
  t.mock.method(Employee, 'findOne', () => chain(null));
  const find = t.mock.method(Employee, 'find', (filter) => {
    assert.ok(filter.email instanceof RegExp);
    assert.equal(filter.email.flags, 'i');
    return chain(filter.email.test('Ali@X.com') ? [emp] : []);
  });
  mockSession(t);
  const res = await loginService.login({ email: 'ali@x.COM', password: 'Secret123' });
  assert.equal(res.user.fullName, 'Ali');
  assert.equal(find.mock.callCount(), 1);
});

test('regex fallback is anchored and escaped', async (t) => {
  t.mock.method(Employee, 'findOne', () => chain(null));
  let pattern;
  t.mock.method(Employee, 'find', (filter) => { pattern = filter.email; return chain([]); });
  await assert.rejects(loginService.login({ email: 'a.b@x.com', password: 'x' }), { status: 401 });
  assert.equal(pattern.test('A.B@X.COM'), true);
  assert.equal(pattern.test('aXb@x.com'), false);
  assert.equal(pattern.test('evil-a.b@x.com'), false);
});

test('login is refused when two accounts share the email ignoring case', async (t) => {
  const a = await makeEmployee('Ali@X.com');
  const b = await makeEmployee('ALI@x.com');
  t.mock.method(Employee, 'findOne', () => chain(null));
  t.mock.method(Employee, 'find', () => chain([a, b]));
  await assert.rejects(loginService.login({ email: 'ali@x.com', password: 'Secret123' }), { status: 401 });
});

test('wrong password still fails', async (t) => {
  const emp = await makeEmployee('ali@x.com');
  t.mock.method(Employee, 'findOne', () => chain(emp));
  await assert.rejects(loginService.login({ email: 'Ali@X.com', password: 'Wrong123' }), { status: 401 });
});

test('employee email is stored trimmed and lowercase', () => {
  const doc = new Employee({ email: '  Ali@X.COM ' });
  assert.equal(doc.email, 'ali@x.com');
  const { value } = createSchema.extract('email').validate('  Ali@X.COM ');
  assert.equal(value, 'ali@x.com');
});
