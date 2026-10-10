// Registers jest-dom custom matchers (toBeInTheDocument, toHaveTextContent,
// …) on vitest's Assertion interface so test files typecheck. Runtime
// registration for the parent-project runner lives in test/setup.ts.
import '@testing-library/jest-dom/vitest';
