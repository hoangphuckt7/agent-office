import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';

export interface DiscoveredSkill {
  name: string;
  description: string;
  content: string;
  source_path: string;
}

export function parseSkillMarkdown(raw: string, fallbackName: string): { name: string; description: string; content: string } {
  const fm = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!fm) {
    return { name: fallbackName, description: '', content: raw.trim() };
  }
  const header = fm[1];
  const body = fm[2].trim();

  const nameMatch = header.match(/^name:\s*(.+)$/m);
  const name = nameMatch ? nameMatch[1].trim().replace(/^["']|["']$/g, '') : fallbackName;

  // Handle single-line or folded/multiline YAML description
  let description = '';
  const descLines = header.split(/\r?\n/);
  for (let i = 0; i < descLines.length; i++) {
    const m = descLines[i].match(/^description:\s*(.*)$/);
    if (!m) continue;
    const rest = m[1].trim();
    if (rest && rest !== '>' && rest !== '>-' && rest !== '|') {
      description = rest.replace(/^["']|["']$/g, '');
    } else {
      const collected: string[] = [];
      for (let j = i + 1; j < descLines.length; j++) {
        if (/^\s+/.test(descLines[j])) collected.push(descLines[j].trim());
        else break;
      }
      description = collected.join(' ').trim();
    }
    break;
  }

  return { name, description, content: body || raw.trim() };
}

function collectSkillFiles(root: string, depth: number, out: string[]) {
  if (depth < 0 || !existsSync(root)) return;
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const full = join(root, e.name);
    if (e.isFile() && e.name === 'SKILL.md') {
      out.push(full);
    } else if (e.isDirectory() && e.name !== 'node_modules' && !e.name.startsWith('.')) {
      collectSkillFiles(full, depth - 1, out);
    }
  }
}

export function discoverLocalSkills(configDir?: string): DiscoveredSkill[] {
  const base = configDir ?? join(homedir(), '.gemini', 'config');
  const files: string[] = [];
  collectSkillFiles(join(base, 'skills'), 2, files);
  collectSkillFiles(join(base, 'plugins'), 3, files);

  const results: DiscoveredSkill[] = [];
  for (const file of files) {
    try {
      const raw = readFileSync(file, 'utf8');
      const fallback = basename(dirname(file));
      const parsed = parseSkillMarkdown(raw, fallback);
      results.push({ ...parsed, source_path: file });
    } catch {
      // Skip unreadable skill files
    }
  }
  return results;
}
