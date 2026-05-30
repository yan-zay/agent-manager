import { Router, Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import { PATHS } from '../utils/paths';
import { success, error } from '../utils/result';

export const requirementsRouter = Router();

function formatTimestamp(): string {
  const now = new Date();
  const y = now.getFullYear();
  const mo = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  const h = String(now.getHours()).padStart(2, '0');
  const mi = String(now.getMinutes()).padStart(2, '0');
  const s = String(now.getSeconds()).padStart(2, '0');
  return `${y}${mo}${d}-${h}${mi}${s}`;
}

requirementsRouter.get('/', (_req: Request, res: Response) => {
  try {
    if (!fs.existsSync(PATHS.requirementsDir)) {
      res.json(success([]));
      return;
    }

    const files = fs.readdirSync(PATHS.requirementsDir)
      .filter(f => f.endsWith('.md'))
      .map(f => {
        const stat = fs.statSync(path.join(PATHS.requirementsDir, f));
        return {
          name: f,
          path: path.join(PATHS.requirementsDir, f),
          size: stat.size,
          modifiedAt: stat.mtime.toISOString(),
        };
      })
      .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));

    res.json(success(files));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json(error(message));
  }
});

requirementsRouter.post('/', (req: Request, res: Response) => {
  try {
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const content = typeof req.body?.content === 'string' ? req.body.content.trim() : '';

    if (!title || !content) {
      res.status(400).json(error('Missing required fields: title, content'));
      return;
    }

    if (title.length > 200) {
      res.status(400).json(error('Title too long (max 200 chars)'));
      return;
    }

    if (content.length > 50000) {
      res.status(400).json(error('Content too long (max 50000 chars)'));
      return;
    }

    if (!fs.existsSync(PATHS.requirementsDir)) {
      fs.mkdirSync(PATHS.requirementsDir, { recursive: true });
    }

    const safeTitle = title.replace(/[^a-zA-Z0-9一-鿿_-]/g, '-').slice(0, 80);
    const fileName = `${formatTimestamp()}-${safeTitle}.md`;
    const filePath = path.join(PATHS.requirementsDir, fileName);

    const fileContent = `# ${title}\n\n创建时间: ${new Date().toISOString()}\n来源: ai_factory-manager\n\n---\n\n${content}\n`;
    fs.writeFileSync(filePath, fileContent, 'utf-8');

    res.json(success({
      fileName,
      path: filePath,
      message: '需求文件已创建，请在 A 节点窗口中处理该请求。',
    }));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json(error(message));
  }
});
