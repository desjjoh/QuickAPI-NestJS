import { Controller, Get, INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { Throttle, ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';

import { GlobalExceptionFilter } from '@/common/filters/global.filter';
import { JwtAuthGuard } from '@/common/guards/jwt.guard';
import { PermissionsGuard } from '@/common/guards/permission.guard';
import { AuditAdministrationController } from '@/modules/api/v1/administration/controllers/audit.controller';
import { AuditAdministrationService } from '@/modules/api/v1/administration/service/audit.service';

@Controller('probe')
class ProbeController {
  @Get()
  public fallback() {
    return {};
  }

  @Get('limited')
  @Throttle({ default: { limit: 1, ttl: 60_000 } })
  public limited() {
    return {};
  }
}

describe('HTTP throttling', () => {
  let app: INestApplication;

  beforeAll(async () => {
    // Use Nest's local test storage here. The Redis suite covers shared state.
    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ limit: 200, ttl: 60_000 }])],
      controllers: [AuditAdministrationController, ProbeController],
      providers: [
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        {
          provide: AuditAdministrationService,
          useValue: { search: () => ({}), detail: () => ({}) },
        },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(PermissionsGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new GlobalExceptionFilter());
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('applies separate administration read quotas to audit search and detail', async () => {
    const http = request(app.getHttpServer());

    await http
      .get('/audits')
      .expect(200)
      .expect('X-RateLimit-Limit', '60')
      .expect('X-RateLimit-Remaining', '59');
    await http
      .get('/audits/V9aKQ2ZxW8M1FJtB')
      .expect(200)
      .expect('X-RateLimit-Limit', '60')
      .expect('X-RateLimit-Remaining', '59');
    await http
      .get('/audits/0123456789abcdef')
      .expect(200)
      .expect('X-RateLimit-Remaining', '58');
  });

  it('blocks excess requests with a retry delay and keeps the fallback independent', async () => {
    const http = request(app.getHttpServer());

    await http
      .get('/probe/limited')
      .expect(200)
      .expect('X-RateLimit-Limit', '1')
      .expect('X-RateLimit-Remaining', '0');
    const blocked = await http.get('/probe/limited').expect(429);

    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect(blocked.body).toEqual({
      status: 429,
      message: 'ThrottlerException: Too Many Requests',
      timestamp: expect.any(Number),
    });
    await http
      .get('/probe')
      .expect(200)
      .expect('X-RateLimit-Limit', '200')
      .expect('X-RateLimit-Remaining', '199');
  });
});
