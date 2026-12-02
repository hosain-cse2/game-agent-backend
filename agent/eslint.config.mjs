import js from '@eslint/js'
import prettier from 'eslint-config-prettier'
import { defineConfig, globalIgnores } from 'eslint/config'
import globals from 'globals'
import tseslint from 'typescript-eslint'

export default defineConfig([
    // experiments/ holds local learning scripts outside tsconfig.json.
    globalIgnores(['dist', 'coverage', 'node_modules', 'experiments']),

    {
        files: ['**/*.js'],

        extends: [js.configs.recommended],

        languageOptions: {
            ecmaVersion: 'latest',
            globals: globals.node,
        },
    },

    {
        files: ['**/*.ts'],

        extends: [js.configs.recommended, tseslint.configs.recommendedTypeChecked],

        languageOptions: {
            ecmaVersion: 'latest',
            globals: globals.node,

            parserOptions: {
                projectService: true,
                tsconfigRootDir: import.meta.dirname,
            },
        },

        rules: {
            // Type safety
            '@typescript-eslint/no-explicit-any': 'error',
            '@typescript-eslint/no-unused-vars': [
                'error',
                {
                    args: 'all',
                    argsIgnorePattern: '^_',
                    varsIgnorePattern: '^_',
                },
            ],

            // Asynchronous operations
            '@typescript-eslint/no-floating-promises': 'error',
            '@typescript-eslint/no-misused-promises': 'error',
            '@typescript-eslint/await-thenable': 'error',

            // Error handling
            '@typescript-eslint/only-throw-error': 'error',

            // Imports
            '@typescript-eslint/consistent-type-imports': 'error',

            // General code quality
            'prefer-const': 'error',
            eqeqeq: ['error', 'always'],
            'no-var': 'error',
            'no-console': ['warn', { allow: ['warn', 'error'] }],
        },
    },

    {
        // Test files only: node:test's describe/it return promises that the
        // test runner awaits itself, so they are safe to leave un-awaited.
        files: ['**/*.test.ts'],

        rules: {
            '@typescript-eslint/no-floating-promises': [
                'error',
                {
                    allowForKnownSafeCalls: [
                        { from: 'package', package: 'node:test', name: ['describe', 'it'] },
                    ],
                },
            ],
        },
    },

    prettier,
])
