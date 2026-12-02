import { build } from '../../package.json';

// Use the same release repository that electron-builder writes to app-update.yml.
const { owner, repo } = build.publish[0];
export const GITHUB_REPOSITORY = `${owner}/${repo}`;
export const PROJECT_URL = `https://github.com/${GITHUB_REPOSITORY}`;
