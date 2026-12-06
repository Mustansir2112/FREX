/**
 * Types and constants for project styling and dependency sniffing.
 *
 * docs/02-LLD.md §6.
 */

/** Packages whose presence is worth telling the model about. */
export const UI_LIBRARIES = [
  'lucide-react', 'react-icons', '@heroicons/react',
  '@mui/material', '@chakra-ui/react', 'antd', '@mantine/core',
  'react-bootstrap', '@headlessui/react', 'framer-motion', 'motion',
  'react-hook-form', 'clsx', 'tailwind-merge', 'class-variance-authority',
];

export const TAILWIND_V3_CONFIGS = [
  'tailwind.config.js', 'tailwind.config.ts',
  'tailwind.config.mjs', 'tailwind.config.cjs',
];

export const MAX_THEME_CHARS = 4000;

export type Pkg = {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
};

export type SniffOptions = {
  /** Repo-relative path of the file being edited; enables per-file detection. */
  targetFile?: string;
};

export type TailwindInfo = {
  present: boolean;
  major: number | null;
  theme: string | null;
  sources: string[];
};
