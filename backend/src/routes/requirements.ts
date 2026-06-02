import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { PATHS } from '../utils/paths';
import { success, error } from '../utils/result';
import { getErrorMessage, getErrorStatus } from '../utils/http';

export const requirementsRouter = Router();

function formatTimestamp(): string {
  const now = new Date();
  const y = now.getUTCFullYear();
  const mo = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  const h = String(now.getUTCHours()).padStart(2, '0');
  const mi = String(now.getUTCMinutes()).padStart(2, '0');
  const s = String(now.getUTCSeconds()).padStart(2, '0');
  const ms = String(now.getUTCMilliseconds()).padStart(3, '0');
  return `${y}${mo}${d}-${h}${mi}${s}${ms}`;
}

requirementsRouter.get('/', async (_req: Request, res: Response) => {
  try {
    if (!fs.existsSync(PATHS.requirementsDir)) {
      res.json(success([]));
      return;
    }

    const entries = await fs.promises.readdir(PATHS.requirementsDir);
    const mdFiles = entries.filter(f => f.endsWith('.md'));

    const files = await Promise.all(
      mdFiles.map(async f => {
        const stat = await fs.promises.stat(path.join(PATHS.requirementsDir, f));
        return {
          name: f,
          path: path.join(PATHS.requirementsDir, f),
          size: stat.size,
          modifiedAt: stat.mtime.toISOString(),
        };
      })
    );

    files.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
    res.json(success(files));
  } catch (err) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)));
  }
});

requirementsRouter.get('/:name', async (req: Request, res: Response) => {
  try {
    const fileName = path.basename(req.params.name as string);
    if (!fileName.endsWith('.md')) {
      res.status(400).json(error('Requirement name must be a markdown file'));
      return;
    }

    const filePath = path.join(PATHS.requirementsDir, fileName);
    const resolvedDir = path.resolve(PATHS.requirementsDir);
    const resolvedFile = path.resolve(filePath);
    if (!resolvedFile.startsWith(resolvedDir + path.sep)) {
      res.status(400).json(error('Invalid requirement name'));
      return;
    }

    const [content, stat] = await Promise.all([
      fs.promises.readFile(resolvedFile, 'utf-8'),
      fs.promises.stat(resolvedFile),
    ]);

    res.json(success({
      name: fileName,
      path: resolvedFile,
      size: stat.size,
      modifiedAt: stat.mtime.toISOString(),
      content,
    }));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      res.status(404).json(error('Requirement file not found'));
      return;
    }
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)));
  }
});

requirementsRouter.post('/', async (req: Request, res: Response) => {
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
      await fs.promises.mkdir(PATHS.requirementsDir, { recursive: true });
    }

    const safeTitle = title.replace(/[^a-zA-Z0-9一-鿿_-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || 'requirement';
    const fileName = `${formatTimestamp()}-${crypto.randomBytes(3).toString('hex')}-${safeTitle}.md`;
    const filePath = path.join(PATHS.requirementsDir, fileName);

    const fileContent = `# ${title}\n\n创建时间: ${new Date().toISOString()}\n来源: ai_factory-manager\n\n---\n\n${content}\n`;
    await fs.promises.writeFile(filePath, fileContent, { encoding: 'utf-8', flag: 'wx' });

    res.json(success({
      fileName,
      path: filePath,
      message: '需求文件已创建，请在 A 节点窗口中处理该请求。',
    }));
  } catch (err) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)));
  }
});
