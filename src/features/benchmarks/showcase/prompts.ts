/** Prompt sets for the showcase: long, open-ended asks so every stream keeps decoding. */

export type PromptSet = 'prose' | 'structured' | 'code' | 'mixed' | 'custom'

export const PROMPT_SETS: { id: PromptSet; label: string; hint: string }[] = [
  { id: 'prose', label: 'Prose', hint: 'Stories, explanations and letters' },
  { id: 'structured', label: 'Structured', hint: 'JSON, YAML, SQL, CSV, tables and logs' },
  { id: 'code', label: 'Code', hint: 'Programs in several languages' },
  { id: 'mixed', label: 'Mixed', hint: 'Prose, structured and code in turn' },
  { id: 'custom', label: 'Custom', hint: 'Your own prompts, one per line' },
]

const PROSE = [
  'Explain how a lighthouse keeper in 1890 would have spent a winter night, hour by hour, in rich detail.',
  'Write a long letter from a botanist on an island expedition to a colleague back home, describing every new plant found.',
  'Describe how bread is made in a busy bakery from 3 a.m. until the shop opens, step by step and with the sounds and smells.',
  'Tell the story of a small river from its source in the mountains to the sea, following one leaf on the water.',
  'Explain to a curious ten-year-old how airplanes stay in the air, with many everyday comparisons.',
  'Write the opening chapters of a mystery set on a night train crossing the mountains in winter.',
  'Describe a week in the life of a beekeeper through the seasons of a single hive, with all the work involved.',
  'Write a travel guide to an imaginary city built on stilts above a lake: districts, food, festivals and customs.',
  'Explain the history of timekeeping from sundials to atomic clocks as an engaging long-form article.',
  'Write a long speech a ship captain gives to the crew before a difficult voyage, then their replies.',
  'Describe how a symphony orchestra prepares for a premiere, from the first rehearsal to the final bow.',
  'Write a nature documentary narration following a fox family through one year in a city park.',
]

const STRUCTURED = [
  'Output only a JSON array of 60 made-up weather station readings with fields station, time, tempC, humidity, windKph and notes.',
  'Write a complete docker-compose YAML for a web app with a reverse proxy, two API services, a worker, Postgres and Redis, with healthchecks and volumes.',
  'Write SQL that creates tables for a library system (books, members, loans, fines) and then inserts 50 rows of sample data.',
  'Output a CSV with a header and 80 rows of invented orders: id, date, customer, item, quantity, unitPrice, country.',
  'Write a long Markdown table comparing 30 programming languages by typing, memory model, first release year and common use.',
  'Output a realistic application log of 100 lines with timestamps, levels, service names and request ids during a traffic spike.',
  'Write an OpenAPI 3 document in YAML for a todo service with users, lists, items, tags and authentication.',
  'Output a GraphQL schema for a music streaming service with artists, albums, tracks, playlists and listening history.',
  'Write a detailed TOML configuration for a fictional message broker: listeners, queues, retention, TLS and limits.',
  'Output a JSON object describing a 7-day conference schedule: tracks, sessions, speakers, rooms and times.',
]

const CODE = [
  'Write a complete Python module for a priority task scheduler with tests, type hints and docstrings.',
  'Write a TypeScript implementation of an LRU cache with TTL support, then a full set of unit tests.',
  'Write a Rust command-line tool that counts words, lines and bytes across files, with argument parsing and tests.',
  'Write a Go HTTP server with routing, JSON handlers for a notes API, middleware for logging and graceful shutdown.',
  'Write a C program that parses a CSV file into structs, sorts it by two keys and prints a report.',
  'Write a SQL migration plus a Python data-access layer for a small inventory system, with tests.',
  'Implement a simple tokenizer and recursive-descent parser for arithmetic expressions in Python, with tests.',
  'Write a React component library of five accessible form controls in TypeScript, with stories and tests.',
  'Write a Bash script that backs up several directories with rotation, logging and a dry-run mode, fully commented.',
  'Implement Dijkstra and A* path finding on a grid in Java, with a small demo and unit tests.',
]

const SETS: Record<Exclude<PromptSet, 'mixed' | 'custom'>, string[]> = { prose: PROSE, structured: STRUCTURED, code: CODE }

/** n prompts from a set (cycling when n is larger than the set); mixed takes prose, structured and code in turn. */
export function pickPrompts(set: Exclude<PromptSet, 'custom'>, n: number): string[] {
  if (set === 'mixed') {
    const order = [PROSE, STRUCTURED, CODE]
    return Array.from({ length: n }, (_, i) => {
      const list = order[i % 3]
      return list[Math.floor(i / 3) % list.length]
    })
  }
  const list = SETS[set]
  return Array.from({ length: n }, (_, i) => list[i % list.length])
}

/** Custom prompts: one per non-empty line. */
export const customPrompts = (text: string) =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
