// The Windows installs' routes (#1337): what to run for each tool and its last job, a start and a cancel. A request names a tool of the table and
// nothing else, so no page can hand the Hive a command. A job reports on the state stream.
import type { Express, Request, Response } from 'express';
import { GIT_FOR_WINDOWS_URL } from './git-for-windows.js';
import type { WingetJobs } from './machine-local-winget.js';
import { TOOL_PAGES } from './tool-pages.js';
import type { Language, MachineInstallsAnswer, WingetTool } from './types.js';
import { tIn } from './ui/i18n.js';
import { isWingetTool, WINGET, WINGET_TOOLS, wingetCommand } from './winget.js';

const HTTP_ACCEPTED = 202;
const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const PATH = '/machines/local/installs';

/** Where winget is looked for: the server's own Windows, or a test's. */
export interface WingetHost { platform: NodeJS.Platform; find(): readonly string[] | undefined }
export interface InstallRouteDeps {
  platform: NodeJS.Platform;
  jobs: WingetJobs;
  language(): Language; // a refusal's words
}

const refuse = (res: Response, code: string, error: string): void => void res.status(HTTP_CONFLICT).json({ error, code });
const pageOf = (tool: WingetTool): string => (tool === 'git' ? GIT_FOR_WINDOWS_URL : TOOL_PAGES[tool]);

function start(tool: WingetTool, res: Response, { jobs, language }: InstallRouteDeps): void {
  const outcome = jobs.start(tool);
  if (outcome === 'no_winget') refuse(res, outcome, tIn(language(), 'refusal.noWinget', { tool: WINGET[tool].name, url: pageOf(tool) }));
  else if (outcome === 'install_running') refuse(res, outcome, tIn(language(), 'refusal.installRunning', { tool: WINGET[jobs.running() ?? tool].name }));
  else res.status(HTTP_ACCEPTED).json({ state: 'running' });
}

export function registerInstallRoutes(app: Express, deps: InstallRouteDeps): void {
  const { platform, jobs, language } = deps;
  const onWindows = (handle: (req: Request, res: Response) => void) => (req: Request, res: Response): void => {
    if (platform === 'win32') handle(req, res);
    else refuse(res, 'not_windows', tIn(language(), 'refusal.installNotWindows'));
  };
  const withTool = (handle: (tool: WingetTool, res: Response) => void) => onWindows((req, res) => {
    const { tool } = req.params;
    if (isWingetTool(tool)) handle(tool, res);
    else res.status(HTTP_NOT_FOUND).json({ error: 'unknown tool' });
  });
  app.get(PATH, onWindows((_req, res) => {
    const installs = WINGET_TOOLS.map((tool) => {
      const state = jobs.stateOf(tool);
      return { tool, command: wingetCommand(tool), ...(state === undefined ? {} : { state }) };
    });
    res.json({ installs } satisfies MachineInstallsAnswer);
  }));
  app.post(`${PATH}/:tool`, withTool((tool, res) => start(tool, res, deps)));
  app.delete(`${PATH}/:tool`, withTool((tool, res) => {
    jobs.cancel(tool);
    res.json({});
  }));
}
