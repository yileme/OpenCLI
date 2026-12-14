/**
 * Vendored third-party re-exports for adapter files.
 *
 * Adapters must not import bare third-party packages directly (see
 * src/package-exports.test.ts); they import them through package
 * public exports instead. Keep this module a pure re-export so
 * runtime behavior stays identical to importing `acorn` directly.
 */
export { parseExpressionAt } from 'acorn';
