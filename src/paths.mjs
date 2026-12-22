import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

// Resolve from this module rather than the working directory or a moved entrypoint.
export const projectRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
export const runtimeDir=path.join(projectRoot,'runtime');
export const exportsDir=path.join(projectRoot,'exports');
export const publicDir=path.join(projectRoot,'public');
export const scriptsDir=path.join(projectRoot,'scripts');
export const memorySkillFile=path.join(projectRoot,'skills','qq-memory-learning','SKILL.md');
export const reactionSkillDirectory=path.join(projectRoot,'skills','qq-reactions');
export const defaultPersonaFile=path.join(projectRoot,'defaults','qq-persona.md');
export const humanizerSkillDirectory=path.join(projectRoot,'skills','humanizer-zh');
export const defaultReactionLibraryDir=path.join(os.homedir(),'Pictures','QQ-Codex-表情库');
export const verificationDir=path.join(exportsDir,'verification','reports');
export const defaultUsersRoot=path.join(projectRoot,'work','qq-users');
export const probeWorkspaceDir=path.resolve(projectRoot,'../../work/probe');
