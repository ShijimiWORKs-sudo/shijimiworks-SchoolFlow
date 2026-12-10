import tseslint from 'typescript-eslint';
export default tseslint.config(
  {ignores: ['**/node_modules/**', '**/.next/**', '**/.expo/**', 'apps/mobile/android/**', 'apps/mobile/ios/**', '.local/**', '.venv/**', 'test-results/**']},
  ...tseslint.configs.recommended,
  {rules: {'@typescript-eslint/no-explicit-any': 'off', '@typescript-eslint/no-unused-vars': ['error', {argsIgnorePattern:'^_', varsIgnorePattern:'^_'}]}},
  {files:['apps/mobile/**/*.cjs'],rules:{'@typescript-eslint/no-require-imports':'off'}}
);
