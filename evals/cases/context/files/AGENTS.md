# AGENTS.md

Welcome! This document provides comprehensive guidance for AI agents working in this codebase. Please read it carefully before making any changes.

## Project Overview

Harbour Tides loads a compact table of tide constants and works out high and low water on the device, so it works on a boat with no signal. It is a modern, robust web application that leverages Vite and TypeScript to deliver a seamless experience.

## Directory Structure

- `src/` - The source code
- `src/components/` - The components
- `src/lib/` - The library code
- `src/store/` - Redux store
- `src/generated/` - Generated code
- `scripts/` - Scripts
- `public/` - Public assets

## Getting Started

Run `npm install` and then `npm run dev`. Open http://localhost:3000.

## Testing

We use Jest. Run `npm test` before every commit. Tests live in `__tests__/`.

## Code Style

- Use 2 spaces for indentation
- Use single quotes
- Write clean, maintainable code
- Follow best practices
- Use meaningful variable names
- Keep functions small and focused
- Add comments where necessary
- Be careful with edge cases

## State Management

All state lives in the Redux store in `src/store/`. Create a slice for each feature.

## Times

- All times inside the app are minutes since midnight in the harbour's own zone, never Date objects. Convert at the edge with `toHarbourMinutes`.

## Conclusion

By following these guidelines, you will help keep the codebase healthy. Happy coding!
