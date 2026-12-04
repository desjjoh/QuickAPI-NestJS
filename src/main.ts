import { checkNest, startNest, stopNest } from '@/config/nest.config';
import { LC } from '@/common/handlers/lifecycle.handler';
import { logger } from '@/config/logger.config';
import { env } from '@/config/environment.config';
import { mode } from '@/config/environment.schema';
import {
  assertRedisAvailable,
  checkRedisAvailable,
} from './common/helpers/redis.helper';
import {
  assertGeoLiteDatabasesAvailable,
  checkGeoLiteDatabasesAvailable,
} from './modules/system/geolocation/services/ip-location.service';

async function bootstrap(): Promise<void> {
  const env_mode: mode = env.NODE_ENV;

  const name: string = env.APP_NAME;
  const version: string = env.APP_VERSION;
  const node_v: string = process.version;

  logger.info(`Booting ${name} v${version} (${env_mode}) — Node.js ${node_v}`);

  LC.register([
    {
      name: 'remote dictionary server (redis)',
      start: assertRedisAvailable,
      check: checkRedisAvailable,
    },
    {
      name: 'local database files (geolite2)',
      start: assertGeoLiteDatabasesAvailable,
      check: checkGeoLiteDatabasesAvailable,
    },
    {
      name: 'http server (nest)',
      start: startNest,
      stop: stopNest,
      check: checkNest,
    },
  ]);

  await LC.startup();

  logger.info(
    `HTTP server running on port ${env.PORT} — ${env.PUBLIC_API_URL}`,
  );
}

bootstrap().catch((err: unknown) => {
  const error: Error = err instanceof Error ? err : new Error(String(err));

  logger.error({ stack: error.stack }, error.message);
  logger.fatal('Fatal error during application bootstrap — forcing exit');

  process.exit(1);
});
