import fs from 'fs';
import yaml from 'js-yaml';

export function readYamlFile<T = unknown>(filePath: string): T {
  const raw = fs.readFileSync(filePath, 'utf-8');
  return yaml.load(raw) as T;
}
