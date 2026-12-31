import type { NewWorkspacePlace } from '../../src/new-workspace-types';
import type { Creation } from '@/lib/new-workspace';
import type { Answers } from './machines-fixtures';

/** The routes a new workspace's dialog reads, for the tests of its parts (#1400). */
export const MACHINES: Answers = { 'GET /machines': { body: { machines: [{ id: 'local', status: 'ready', used: true, lacks: [] }] } } };
export const checkRoute = ({ name, parent, machine = 'local' }: NewWorkspacePlace): string => `GET /new-workspace/check?${new URLSearchParams({ name, parent, machine })}`;
export const formOf = (over: Partial<Creation> = {}): Creation => ({ isOpen: true, phase: 'form', at: 'folder', ...over });
