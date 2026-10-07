/** Supported recovery runs on one Linux host. Never inherit a remote Docker
 * context or DOCKER_HOST when inspecting or starting its storage services. */
export const LOCAL_RECOVERY_DOCKER = ['--host', 'unix:///var/run/docker.sock'] as const;
