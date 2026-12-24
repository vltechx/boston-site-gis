import { describe, expect, test } from 'bun:test';
import { databaseUrlProblem, redactDatabaseError } from './dbUrl';

// Fake credentials only.
const GOOD = 'postgres://app_readonly:s3cret-pass@ep-cool-name-12345678-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require';

describe('databaseUrlProblem', () => {
  test('accepts well-formed connection strings', () => {
    expect(databaseUrlProblem(GOOD)).toBeNull();
    expect(databaseUrlProblem('postgres://postgres:postgres@localhost:5433/boston_site_gis')).toBeNull();
    expect(databaseUrlProblem('postgresql://u:p%3Fw%40rd@db.example.com/x?sslmode=require&channel_binding=require')).toBeNull();
  });

  test('rejects a full URL pasted inside the placeholder (the Step 9 deploy failure)', () => {
    const pasted =
      'postgres://postgresql://neondb_owner:fake_pw@ep-cool-name-12345678-pooler.c-2.us-east-2.aws.neon.tech/neondb' +
      '?sslmode=require&channel_binding=require@ep-...-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require';
    const problem = databaseUrlProblem(pasted);
    expect(problem).toContain('more than one connection string');
    expect(problem).not.toContain('fake_pw');
  });

  test('rejects unencoded special characters in the password', () => {
    expect(databaseUrlProblem('postgres://u:pa?ss@host/db')).toContain("unencoded '/', '?' or '#'");
    expect(databaseUrlProblem('postgres://u:pa/ss@host/db')).toContain("unencoded '/', '?' or '#'");
    expect(databaseUrlProblem('postgres://u:pa@ss@host/db')).toContain("unencoded '@'");
  });

  test('rejects placeholders and other schemes', () => {
    expect(databaseUrlProblem('postgres://app_readonly:pw@ep-...-pooler.us-east-2.aws.neon.tech/neondb')).toContain('placeholder');
    expect(databaseUrlProblem('postgres://app_readonly:<password>@host/neondb')).toContain('placeholder');
    expect(databaseUrlProblem('mysql://u:p@host/db')).toContain('must start with');
  });
});

describe('redactDatabaseError', () => {
  test('removes the password, URLs and echoed values', () => {
    const raw = 'postgres://u:p%3Fsecret@host/db';
    const msg = "bad p?secret and p%3Fsecret at postgres://u:p%3Fsecret@host/db. Received 'p?secret&x=1'";
    const out = redactDatabaseError(msg, raw);
    expect(out).not.toContain('secret');
    expect(out).toContain('****');
  });
});
