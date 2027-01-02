import { RequestTransactionService } from '@/modules/system/transactions/services/request-transaction.service';
import {
  ExecutionContext,
  ForbiddenException,
  ConflictException,
  INestApplication,
  NotFoundException,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { JwtAuthGuard } from '@/common/guards/jwt.guard';
import { PermissionsGuard } from '@/common/guards/permission.guard';
import { IdempotencyInterceptor } from '@/common/interceptors/idempotency.interceptor';
import { sanitizeHeadersMiddleware } from '@/common/middleware/header-sanitization.middleware';
import { IdempotencyService } from '@/modules/system/idempotency/services/idempotency.service';
import { idempotencyTestStore } from '../../../../../../helpers/idempotency-test-store';
import { UserAdministrationController } from '@/modules/api/v1/administration/controllers/users.controller';
import { UserAdminService } from '@/modules/api/v1/administration/service/users.service';
import { UserActivityAdminService } from '@/modules/api/v1/administration/service/user-activity.service';

describe('user administration idempotency HTTP contracts', () => {
  let app: INestApplication;
  let permitted = true;
  let deleted = false;
  const version = 1;
  const id = '1234567890ABCDEF';
  const store = idempotencyTestStore();
  const service = {
    removeUser: jest.fn(
      async (
        _actor: { id: string },
        _id: string,
        body: { expected_version: number },
      ) => {
        if (deleted) throw new NotFoundException();
        if (body.expected_version !== version) throw new ConflictException();
        deleted = true;
      },
    ),
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [UserAdministrationController],
      providers: [
        IdempotencyInterceptor,
        { provide: RequestTransactionService, useValue: store.transactions },
        { provide: UserAdminService, useValue: service },
        { provide: UserActivityAdminService, useValue: {} },
        {
          provide: IdempotencyService,
          useValue: new IdempotencyService(store.repository),
        },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (context: ExecutionContext) => {
          const req = context.switchToHttp().getRequest();
          if (!req.headers.authorization) throw new UnauthorizedException();
          req.user = { userEntity: { id: req.headers.authorization } };
          return true;
        },
      })
      .overrideGuard(PermissionsGuard)
      .useValue({
        canActivate: () => {
          if (!permitted) throw new ForbiddenException();
          return true;
        },
      })
      .compile();
    app = module.createNestApplication({ logger: false });
    app.use(sanitizeHeadersMiddleware());
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.init();
  });
  beforeEach(() => {
    jest.clearAllMocks();
    store.rows.clear();
    permitted = true;
    deleted = false;
  });
  afterAll(async () => {
    await app?.close();
  });
  const deletion = () =>
    request(app.getHttpServer()).post(`/users/${id}/delete`);
  const body = { expected_version: version, reason_code: 'user_request' };
  const remove = (actor = 'admin') =>
    deletion()
      .set('Authorization', actor)
      .set('Idempotency-Key', 'remove')
      .send(body);

  it('replays deletion as bodyless 204 without looking up the removed user again', async () => {
    for (let attempt = 0; attempt < 2; attempt++)
      expect((await remove().expect(204)).text).toBe('');
    expect(service.removeUser).toHaveBeenCalledTimes(1);
    expect(service.removeUser).toHaveBeenCalledWith({ id: 'admin' }, id, body);
    await request(app.getHttpServer())
      .post(`/users/${id}/delete`)
      .set('Authorization', 'admin')
      .set('Idempotency-Key', 'remove')
      .send({ expected_version: 1, reason_code: 'policy_enforcement' })
      .expect(409);
    expect(service.removeUser).toHaveBeenCalledTimes(1);
  });
  it('isolates actor scopes and still checks permissions and authentication before replay', async () => {
    await remove().expect(204);
    // A different administrator reaches the service after the user is gone.
    await remove('other-admin').expect(404);
    expect(service.removeUser).toHaveBeenCalledTimes(2);
    await deletion().set('Idempotency-Key', 'remove').send(body).expect(401);
    permitted = false;
    await remove().expect(403);
    expect(service.removeUser).toHaveBeenCalledTimes(2);
  });
  it('does not retain invalid requests or replay unkeyed deletions', async () => {
    await deletion()
      .set('Authorization', 'admin')
      .set('Idempotency-Key', 'invalid')
      .send({ ...body, expected_version: 0 })
      .expect(400);
    expect(service.removeUser).not.toHaveBeenCalled();
    expect(store.rows.size).toBe(0);

    const unkeyed = () => deletion().set('Authorization', 'admin').send(body);
    await unkeyed().expect(204);
    await unkeyed().expect(404);
    expect(service.removeUser).toHaveBeenCalledTimes(2);
    expect(store.rows.size).toBe(0);
  });
});
