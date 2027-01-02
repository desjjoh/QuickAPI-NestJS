import { RequestMethod, type Type } from '@nestjs/common';
import { METHOD_METADATA, MODULE_METADATA } from '@nestjs/common/constants';
import type { Routes } from '@nestjs/core';
import { ApiV1Module, apiV1Routes } from '@/modules/api/v1/v1.module';

function moduleControllers(module: Type<object>): Type<object>[] {
  return (
    (Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, module) as
      | Type<object>[]
      | undefined) ?? []
  );
}

function routedControllers(
  routes: ReadonlyArray<Routes[number] | Type<object>>,
): Type<object>[] {
  return routes.flatMap((route) => {
    if (typeof route === 'function') return moduleControllers(route);

    return [
      ...(route.module ? moduleControllers(route.module) : []),
      ...routedControllers(route.children ?? []),
    ];
  });
}

const controllers = new Set<Type<object>>([
  ...moduleControllers(ApiV1Module),
  ...routedControllers(apiV1Routes),
]);
export const v1Handlers = [...controllers].flatMap((controller) =>
  Object.getOwnPropertyNames(controller.prototype).flatMap((name) => {
    const handler: unknown = Object.getOwnPropertyDescriptor(
      controller.prototype,
      name,
    )?.value;

    if (typeof handler !== 'function') return [];
    const method = Reflect.getMetadata(METHOD_METADATA, handler) as
      | RequestMethod
      | undefined;

    return method === undefined
      ? []
      : [{ name: `${controller.name}.${name}`, controller, handler, method }];
  }),
);
