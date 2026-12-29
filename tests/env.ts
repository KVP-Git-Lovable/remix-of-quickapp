// Where the recorded browser tests run and who signs in.
//
// Every value comes from the environment. This folder must never hold a real
// address, e-mail or password. Set them in the shell, or as GitHub secrets:
//
//   QA_BASE_URL       the app to test, for example http://localhost:8080
//   QA_TEST_EMAIL     the test account's e-mail
//   QA_TEST_PASSWORD  the test account's password
//
// A missing value stops the test before it opens a page, so a test never runs
// against a site that nobody chose.

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is not set. tests/env.ts lists what the browser tests need.`);
  }
  return value;
}

export const qaBaseUrl = (): string => required('QA_BASE_URL');
export const qaEmail = (): string => required('QA_TEST_EMAIL');
export const qaPassword = (): string => required('QA_TEST_PASSWORD');
