import {
  assert,
  assertEquals,
  assertRejects,
  assertStrictEquals,
  assertThrows,
} from "@std/assert";
import {
  defineStore,
  type GetServiceType,
  type GetStoreKeys,
  type Store,
  StoreDefinition,
} from "./mod.ts";

Deno.test("StoreBuilder ctor", () => {
  assertThrows(
    () => new (StoreDefinition as any)(),
    Error,
    "Use the `defineStore` export instead.",
  );
});

Deno.test("adding", () => {
  let aCreatedTimes = 0;
  const store = defineStore()
    .add("A", () => {
      aCreatedTimes++;
      return { value: 5 };
    })
    .add("B", (store) => {
      return { a: store.get("A") };
    })
    .finalize();
  assertEquals(aCreatedTimes, 0);
  const a1 = store.get("A");
  assertEquals(aCreatedTimes, 1);
  const a2 = store.get("A");
  assertEquals(aCreatedTimes, 1);
  a1.value = 123;
  assertEquals(a2.value, 123);
  const b = store.get("B");
  assertEquals(b.a.value, 123);
  assertEquals(aCreatedTimes, 1);

  // @ts-expect-error ensure accessing an unknown property errors
  b.a.value2;
});

Deno.test("key not in store", () => {
  const store = defineStore().finalize();
  assertThrows(
    // @ts-expect-error "something" is not in the store
    () => store.get("something"),
    Error,
    "Store did not contain key: something",
  );
});

Deno.test("service defined multiple times", () => {
  assertThrows(
    () => defineStore().add("a", () => {}).add("a", () => {}),
    Error,
    "Service already defined: a",
  );
  assertThrows(
    () =>
      defineStore()
        .add("a", () => {})
        .finalize()
        .createChild()
        .add("a", () => {}),
    Error,
    "Service already defined: a",
  );
});

Deno.test("async", async () => {
  const store = defineStore()
    .add("A", () => {
      return Promise.resolve({ value: 5 });
    })
    .finalize();

  await assertPromise();
  await assertPromise();

  async function assertPromise() {
    const promise = store.get("A");
    assert(promise instanceof Promise);
    const value = await promise;
    assertEquals(value.value, 5);
  }
});

Deno.test("dispose", () => {
  let disposeCount = 0;
  {
    const disposableFactory = () => {
      return {
        [Symbol.dispose]() {
          disposeCount++;
        },
      };
    };
    using store = defineStore()
      .add("A", disposableFactory)
      .add("B", disposableFactory)
      .finalize();
    store.get("A"); // only create A
  }
  assertEquals(disposeCount, 1);
});

Deno.test("async dispose", async () => {
  let disposeCount = 0;
  const disposableFactory = () => {
    return {
      [Symbol.dispose]() {
        disposeCount++;
      },
    };
  };
  let asyncDisposeCount = 0;
  const asyncDisposableFactory = () => {
    return {
      [Symbol.asyncDispose]() {
        asyncDisposeCount++;
        return Promise.resolve();
      },
    };
  };
  {
    await using store = defineStore()
      .add("A", asyncDisposableFactory)
      .add("B", asyncDisposableFactory) // don't create
      .add("C", disposableFactory)
      .add("D", () => {
        // will prefer async
        return {
          ...disposableFactory(),
          ...asyncDisposableFactory(),
        };
      })
      .finalize();
    store.get("A");
    store.get("C");
    store.get("D");
  }
  assertEquals(asyncDisposeCount, 2);
  assertEquals(disposeCount, 1);
});

Deno.test("async dispose used in using", () => {
  assertThrows(
    () => {
      using store = defineStore()
        .add("A", () => {
          return {
            [Symbol.asyncDispose]() {
              return Promise.resolve();
            },
          };
        })
        .finalize();
      store.get("A");
    },
    Error,
    "Cannot dispose a container containing async disposables. Use `await using` instead of `using`.",
  );
});

Deno.test("transient", () => {
  let aCreatedTimes = 0;
  const store = defineStore()
    .addTransient("A", () => {
      aCreatedTimes++;
      return { value: 5 };
    })
    .add("B", (store) => {
      return store.get("A");
    })
    .finalize();
  assertEquals(aCreatedTimes, 0);
  const a1 = store.get("A");
  const a2 = store.get("A");
  assertEquals(aCreatedTimes, 2);
  a1.value = 123;
  assertEquals(a2.value, 5);
  const b1 = store.get("B");
  const b2 = store.get("B");
  b1.value = 123;
  assertEquals(b2.value, 123);
  assertEquals(aCreatedTimes, 3);
});

Deno.test("branching", () => {
  let aCreatedTimes = 0;
  let bCreatedTimes = 0;
  let cCreatedTimes = 0;
  const storeA = defineStore()
    .add("A", () => {
      aCreatedTimes++;
      return { value: 5 };
    })
    .finalize();

  const childB = storeA.createChild()
    .add("B", (store) => {
      assertEquals(store.get("A").value, 5);
      bCreatedTimes++;
      return 1;
    });
  const childC = storeA.createChild()
    .add("C", () => {
      cCreatedTimes++;
      return 2;
    });

  const storeB1 = childB.finalize();
  const storeB2 = childB.finalize();
  const storeC = childC.finalize();

  assertEquals(storeA.get("A").value, 5);
  assertEquals(storeB1.get("B"), 1);
  assertEquals(storeB2.get("B"), 1);
  assertEquals(storeC.get("C"), 2);

  assertEquals(aCreatedTimes, 1);
  assertEquals(bCreatedTimes, 2);
  assertEquals(cCreatedTimes, 1);
});

Deno.test("error", async () => {
  let i = 0;
  const store = defineStore()
    .add("a", async () => {
      i++;
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (i === 1) {
        throw new Error("Error");
      }
      return 1;
    })
    .finalize();

  const errorPromise1 = store.get("a");
  const errorPromise2 = store.get("a");

  await assertRejects(() => errorPromise1);
  await assertRejects(() => errorPromise2);

  // will succeed after failing
  assertEquals(await store.get("a"), 1);
});

Deno.test("store can be typed easily", () => {
  interface Services {
    a: { value: 1 };
    b: { value: 2 };
  }

  function getDefinition(): StoreDefinition<Services> {
    return defineStore()
      .add("a", () => ({ value: 1 } as const))
      .add("b", () => ({ value: 2 } as const));
  }

  function getStore(): Store<Services> {
    return getDefinition().finalize();
  }

  const store = getStore();
  assertEquals(store.get("a").value, 1);
  assertEquals(store.get("b").value, 2);
});

Deno.test("override service - given original store and a store copy, expect original to be unmodified", () => {
  let originalCreatedTimes = 0;
  let overrideCreatedTimes = 0;

  const originalStoreDef = defineStore()
    .add("A", () => {
      originalCreatedTimes++;
      return { value: "original", type: "original" };
    })
    .add("B", (store) => {
      return { a: store.get("A") };
    });

  const overriddenStoreDef = originalStoreDef
    .override("A", () => {
      overrideCreatedTimes++;
      return { value: "overridden", type: "mock" };
    });

  const originalStore = originalStoreDef.finalize();
  const overriddenStore = overriddenStoreDef.finalize();

  // Original store should use original implementation
  const originalA = originalStore.get("A");
  assertEquals(originalA.value, "original");
  assertEquals(originalA.type, "original");
  assertEquals(originalCreatedTimes, 1);
  assertEquals(overrideCreatedTimes, 0);

  // Overridden store should use overridden implementation
  const overriddenA = overriddenStore.get("A");
  assertEquals(overriddenA.value, "overridden");
  assertEquals(overriddenA.type, "mock");
  assertEquals(originalCreatedTimes, 1);
  assertEquals(overrideCreatedTimes, 1);

  // B service should use the same memoized overridden A
  const overriddenB = overriddenStore.get("B");
  assertEquals(overriddenB.a.value, "overridden");
  assertEquals(overriddenB.a.type, "mock");
  assertStrictEquals(overriddenB.a, overriddenA);
  assertEquals(overrideCreatedTimes, 1);
});

Deno.test("override service in child store", () => {
  const parentStore = defineStore()
    .add("shared", () => ({ value: "parent" }))
    .finalize();

  const childDef = parentStore.createChild()
    .add("child", (store) => {
      return { shared: store.get("shared") };
    });

  const overriddenChildDef = childDef
    .override("shared", () => ({ value: "overridden" }));

  const normalChildStore = childDef.finalize();
  const overriddenChildStore = overriddenChildDef.finalize();

  // Normal child should use parent's shared service
  assertEquals(normalChildStore.get("shared").value, "parent");
  assertEquals(normalChildStore.get("child").shared.value, "parent");

  // Overridden child should use overridden shared service
  assertEquals(overriddenChildStore.get("shared").value, "overridden");
  assertEquals(overriddenChildStore.get("child").shared.value, "overridden");
});

Deno.test("override with async service", async () => {
  const storeDef = defineStore()
    .add("async", async () => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      return { value: "original" };
    });

  const overriddenStoreDef = storeDef
    .override("async", () => {
      return Promise.resolve({ value: "mocked" });
    });

  const store = overriddenStoreDef.finalize();
  const result = await store.get("async");
  assertEquals(result.value, "mocked");
});

Deno.test("override should take precedence over memorized values", async () => {
  let syncOriginalCallCount = 0;
  let syncOverrideCallCount = 0;
  let asyncOriginalCallCount = 0;
  let asyncOverrideCallCount = 0;

  const storeDef = defineStore()
    .add("syncService", () => {
      syncOriginalCallCount++;
      return { value: "original", callCount: syncOriginalCallCount };
    })
    .add("asyncService", async () => {
      asyncOriginalCallCount++;
      await new Promise((resolve) => setTimeout(resolve, 1));
      return { value: "original", callCount: asyncOriginalCallCount };
    });

  const store = storeDef.finalize();

  // Test sync service memorization
  const firstSyncCall = store.get("syncService");
  assertEquals(firstSyncCall.value, "original");
  assertEquals(firstSyncCall.callCount, 1);
  assertEquals(syncOriginalCallCount, 1);

  // Get it again to confirm memorization is working
  const secondSyncCall = store.get("syncService");
  assertEquals(secondSyncCall.value, "original");
  assertEquals(secondSyncCall.callCount, 1); // Same object reference
  assertEquals(syncOriginalCallCount, 1); // Factory not called again

  // Test async service memorization
  const firstAsyncCall = await store.get("asyncService");
  assertEquals(firstAsyncCall.value, "original");
  assertEquals(firstAsyncCall.callCount, 1);
  assertEquals(asyncOriginalCallCount, 1);

  // Get it again to confirm memorization is working
  const secondAsyncCall = await store.get("asyncService");
  assertEquals(secondAsyncCall.value, "original");
  assertEquals(secondAsyncCall.callCount, 1); // Same object reference
  assertEquals(asyncOriginalCallCount, 1); // Factory not called again

  // Now override both services - these should take precedence over memorized values
  const overriddenStoreDef = storeDef
    .override("syncService", () => {
      syncOverrideCallCount++;
      return { value: "overridden", callCount: syncOverrideCallCount };
    })
    .override("asyncService", async () => {
      asyncOverrideCallCount++;
      await new Promise((resolve) => setTimeout(resolve, 1));
      return { value: "overridden", callCount: asyncOverrideCallCount };
    });

  const overriddenStore = overriddenStoreDef.finalize();

  // The overridden store should return the overridden values, not the memorized originals
  const overriddenSyncResult = overriddenStore.get("syncService");
  assertEquals(overriddenSyncResult.value, "overridden");
  assertEquals(overriddenSyncResult.callCount, 1);
  assertEquals(syncOverrideCallCount, 1);
  assertEquals(syncOriginalCallCount, 1); // Original factory should not be called again

  const overriddenAsyncResult = await overriddenStore.get("asyncService");
  assertEquals(overriddenAsyncResult.value, "overridden");
  assertEquals(overriddenAsyncResult.callCount, 1);
  assertEquals(asyncOverrideCallCount, 1);
  assertEquals(asyncOriginalCallCount, 1); // Original factory should not be called again
});

Deno.test("override should work with child stores and memorized values", () => {
  let parentCallCount = 0;
  let overrideCallCount = 0;

  const parentStore = defineStore()
    .add("parentService", () => {
      parentCallCount++;
      return { value: "parent", callCount: parentCallCount };
    })
    .finalize();

  // Access the parent service to memorize it
  const parentResult = parentStore.get("parentService");
  assertEquals(parentResult.value, "parent");
  assertEquals(parentCallCount, 1);

  // Create child store definition and override the parent service
  const childStoreDef = parentStore.createChild()
    .add("childService", (store) => {
      const parent = store.get("parentService");
      return { parentValue: parent.value, childValue: "child" };
    })
    .override("parentService", () => {
      overrideCallCount++;
      return { value: "overridden", callCount: overrideCallCount };
    });

  const childStore = childStoreDef.finalize();

  // The child store should use the overridden parent service, not the memorized one
  const childParentResult = childStore.get("parentService");
  assertEquals(childParentResult.value, "overridden");
  assertEquals(childParentResult.callCount, 1);
  assertEquals(overrideCallCount, 1);
  assertEquals(parentCallCount, 1); // Parent factory should not be called again

  // The child service should also receive the overridden parent service
  const childServiceResult = childStore.get("childService");
  assertEquals(childServiceResult.parentValue, "overridden");
  assertEquals(childServiceResult.childValue, "child");

  // Verify parent store is unaffected and still returns memorized value
  const parentResultAgain = parentStore.get("parentService");
  assertEquals(parentResultAgain.value, "parent");
  assertEquals(parentCallCount, 1); // Still no additional calls
});

Deno.test("GetStoreKeys type extracts service keys", () => {
  const storeDef = defineStore()
    .add("db", () => ({ connect: () => {} }))
    .add("userService", () => ({ getUser: () => {} }))
    .add("authService", () => ({ login: () => {} }));

  const store = storeDef.finalize();

  // Type tests - these should compile without errors
  const keyFromStore: GetStoreKeys<typeof store> = "db";
  const keyFromStoreDef: GetStoreKeys<typeof storeDef> = "userService";

  // Runtime verification that the keys actually exist
  assert(store.has(keyFromStore));
  assert(store.has(keyFromStoreDef));
  assert(store.has("authService"));

  // Verify we can use the extracted keys to get services
  const db = store.get(keyFromStore as "db");
  const userService = store.get(keyFromStoreDef as "userService");
  assertEquals(typeof db.connect, "function");
  assertEquals(typeof userService.getUser, "function");

  // Type assertion to verify the union type is correct
  type Keys = GetStoreKeys<typeof store>;
  const validKeys: Keys[] = ["db", "userService", "authService"];

  // Verify all keys are valid
  for (const key of validKeys) {
    assert(store.has(key));
  }
});

Deno.test("GetServiceType extracts service types", () => {
  interface DbService {
    connect: () => void;
    query: (sql: string) => Promise<unknown>;
  }

  interface UserService {
    getUser: (id: number) => Promise<{ name: string }>;
    deleteUser: (id: number) => Promise<void>;
  }

  const storeDef = defineStore()
    .add("db", (): DbService => ({
      connect: () => {},
      query: () => Promise.resolve({}),
    }))
    .add("userService", (): UserService => ({
      getUser: () => Promise.resolve({ name: "test" }),
      deleteUser: () => Promise.resolve(),
    }))
    .add("counter", () => ({ value: 42 }));

  const store = storeDef.finalize();

  // Type tests - verify the extracted types match the actual service types
  type DbType = GetServiceType<typeof store, "db">;
  type UserServiceType = GetServiceType<typeof storeDef, "userService">;
  type CounterType = GetServiceType<typeof store, "counter">;

  // Runtime verification that the services work as expected
  const db = store.get("db") satisfies DbType;
  const userService = store.get("userService") satisfies UserServiceType;
  const counter = store.get("counter") satisfies CounterType;

  assertEquals(typeof db.connect, "function");
  assertEquals(typeof db.query, "function");
  assertEquals(typeof userService.getUser, "function");
  assertEquals(typeof userService.deleteUser, "function");
  assertEquals(counter.value, 42);

  // Verify the types are correctly inferred
  db.connect();
  assertEquals(typeof db.query("SELECT * FROM users"), "object"); // Promise

  // Type assertion to ensure the types match expectations
  const _dbTypeCheck: DbType extends DbService ? true : false = true;
  const _userServiceTypeCheck: UserServiceType extends UserService ? true
    : false = true;
  const _counterTypeCheck: CounterType extends { value: number } ? true
    : false = true;

  assert(_dbTypeCheck);
  assert(_userServiceTypeCheck);
  assert(_counterTypeCheck);
});

Deno.test("Object.prototype property names work as service keys", () => {
  const emptyStore = defineStore().finalize();
  assertEquals(emptyStore.has("toString" as never), false);
  assertEquals(emptyStore.has("constructor" as never), false);
  assertEquals(emptyStore.has("hasOwnProperty" as never), false);
  assertEquals(emptyStore.has("__proto__" as never), false);
  assertThrows(
    () => emptyStore.get("toString" as never),
    Error,
    "Store did not contain key: toString",
  );

  let toStringCalls = 0;
  let protoCalls = 0;
  const def = defineStore()
    .add("toString", () => ({ id: ++toStringCalls }))
    .add("constructor", () => "ctor-value")
    .add("hasOwnProperty", () => "own-value")
    .add("__proto__", () => ({ id: ++protoCalls }));

  assertThrows(
    () => def.add("toString", () => ({ id: 999 })),
    Error,
    "Service already defined: toString",
  );

  const store = def.finalize();

  assert(store.has("toString"));
  assert(store.has("constructor"));
  assert(store.has("hasOwnProperty"));
  assert(store.has("__proto__"));

  const ts1 = store.get("toString");
  const ts2 = store.get("toString");
  assertStrictEquals(ts1, ts2);
  assertEquals(toStringCalls, 1);

  assertEquals(store.get("constructor"), "ctor-value");
  assertEquals(store.get("hasOwnProperty"), "own-value");

  const p1 = store.get("__proto__");
  const p2 = store.get("__proto__");
  assertStrictEquals(p1, p2);
  assertEquals(protoCalls, 1);

  const overridden = def.override("toString", () => ({ id: 42 })).finalize();
  assertEquals(overridden.get("toString"), { id: 42 });

  const child = store.createChild().finalize();
  assert(child.has("toString"));
  assertStrictEquals(child.get("toString"), ts1);
});

Deno.test("addTransient does not mutate the factory function", () => {
  let count = 0;
  const sharedFactory = Object.freeze(() => ({ id: ++count }));

  const store = defineStore()
    .addTransient("transientService", sharedFactory)
    .add("memoizedService", sharedFactory)
    .finalize();

  const t1 = store.get("transientService");
  const t2 = store.get("transientService");
  assertEquals(t1.id, 1);
  assertEquals(t2.id, 2);

  const m1 = store.get("memoizedService");
  const m2 = store.get("memoizedService");
  assertEquals(m1.id, 3);
  assertEquals(m2.id, 3);
  assertStrictEquals(m1, m2);
  assertEquals("transient" in sharedFactory, false);

  // factory with a pre-existing transient property stays memoized with add()
  let preMarkedCount = 0;
  const preMarkedFactory = Object.assign(() => ({ id: ++preMarkedCount }), {
    transient: true,
  });
  const preMarkedStore = defineStore()
    .add("service", preMarkedFactory)
    .finalize();
  assertStrictEquals(
    preMarkedStore.get("service"),
    preMarkedStore.get("service"),
  );
  assertEquals(preMarkedCount, 1);
});

Deno.test("non-arrow factories are invoked with undefined this", () => {
  let addThis: unknown = "sentinel";
  let transientThis: unknown = "sentinel";
  let overrideThis: unknown = "sentinel";
  const store = defineStore()
    .add("a", function (this: unknown) {
      addThis = this;
      return 1;
    })
    .addTransient("b", function (this: unknown) {
      transientThis = this;
      return 2;
    })
    .add("c", () => 3)
    .override("c", function (this: unknown) {
      overrideThis = this;
      return 4;
    })
    .finalize();

  assertEquals(store.get("a"), 1);
  assertEquals(store.get("b"), 2);
  assertEquals(store.get("c"), 4);
  assertStrictEquals(addThis, undefined);
  assertStrictEquals(transientThis, undefined);
  assertStrictEquals(overrideThis, undefined);
});

Deno.test("symbol keys format cleanly in error messages", () => {
  const sym = Symbol("svc");
  const emptyStore = defineStore().finalize();
  assertThrows(
    () => emptyStore.get(sym as never),
    Error,
    "Store did not contain key: Symbol(svc)",
  );

  const def = defineStore().add(sym as any, () => 1);
  assertThrows(
    () => def.add(sym as any, () => 2),
    Error,
    "Service already defined: Symbol(svc)",
  );
});

Deno.test("override memoizes, disposes, and deduplicates async overrides", async () => {
  let syncDisposeCount = 0;
  let asyncDisposeCount = 0;
  let syncCreateCount = 0;
  let asyncCreateCount = 0;

  const def = defineStore()
    .add("sync", () => ({
      value: "orig",
      [Symbol.dispose]() {},
    }))
    .add("async", () =>
      Promise.resolve({
        value: "orig",
        [Symbol.asyncDispose]() {
          return Promise.resolve();
        },
      }));

  const overriddenDef = def
    .override("sync", () => {
      syncCreateCount++;
      return {
        value: "mock",
        [Symbol.dispose]() {
          syncDisposeCount++;
        },
      };
    })
    .override("async", async () => {
      asyncCreateCount++;
      await new Promise((resolve) => setTimeout(resolve, 0));
      return {
        value: "mock-async",
        [Symbol.asyncDispose]() {
          asyncDisposeCount++;
          return Promise.resolve();
        },
      };
    });

  {
    await using store = overriddenDef.finalize();
    const s1 = store.get("sync");
    const s2 = store.get("sync");
    assertStrictEquals(s1, s2);
    assertEquals(syncCreateCount, 1);

    const p1 = store.get("async");
    const p2 = store.get("async");
    const [a1, a2] = await Promise.all([p1, p2]);
    assertStrictEquals(a1, a2);
    assertStrictEquals(await store.get("async"), a1);
    assertEquals(asyncCreateCount, 1);
  }

  assertEquals(syncDisposeCount, 1);
  assertEquals(asyncDisposeCount, 1);
});

Deno.test("async override evicts failed promise and retries", async () => {
  let attempts = 0;
  const store = defineStore()
    .add("async", () => Promise.resolve("orig"))
    .override("async", async () => {
      attempts++;
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (attempts === 1) {
        throw new Error("override failed");
      }
      return "recovered";
    })
    .finalize();

  const p1 = store.get("async");
  const p2 = store.get("async");
  await assertRejects(() => p1, Error, "override failed");
  await assertRejects(() => p2, Error, "override failed");
  assertEquals(await store.get("async"), "recovered");
  assertEquals(attempts, 2);
});

Deno.test("override followed by add preserves override and rejects duplicates", () => {
  const def = defineStore()
    .add("a", () => "orig-a")
    .add("prefix", () => "p:")
    .override("a", (store) => `${store.get("prefix")}mock-a`)
    .add("b", (store) => `b(${store.get("a")})`);

  assertThrows(
    () => def.add("a", () => "dup"),
    Error,
    "Service already defined: a",
  );

  const store = def.finalize();
  assertEquals(store.get("a"), "p:mock-a");
  assertEquals(store.get("b"), "b(p:mock-a)");

  const childDef = store.createChild()
    .override("a", () => "child-mock-a");
  assertThrows(
    () => childDef.add("a", () => "dup"),
    Error,
    "Service already defined: a",
  );
  assertEquals(childDef.finalize().get("a"), "child-mock-a");
});

Deno.test("override preserves transient behavior across root and child stores", () => {
  let rootCount = 0;
  let childCount = 0;

  const rootDef = defineStore()
    .addTransient("id", () => `orig-${++rootCount}`);

  const overriddenRoot = rootDef
    .override("id", () => `root-override-${++rootCount}`)
    .finalize();

  assertEquals(overriddenRoot.get("id"), "root-override-1");
  assertEquals(overriddenRoot.get("id"), "root-override-2");

  // verify multi-level child inheritance (grandparent -> parent -> child)
  const grandparent = rootDef.finalize();
  const parent = grandparent.createChild().finalize();
  const child = parent.createChild()
    .override("id", () => `child-override-${++childCount}`)
    .finalize();

  assertEquals(child.get("id"), "child-override-1");
  assertEquals(child.get("id"), "child-override-2");

  // chaining multiple overrides uses the latest factory and keeps transient
  let chainedCount = 0;
  const chained = rootDef
    .override("id", () => "first")
    .override("id", () => `second-${++chainedCount}`)
    .finalize();
  assertEquals(chained.get("id"), "second-1");
  assertEquals(chained.get("id"), "second-2");
});

Deno.test("override throws when service is not defined", () => {
  const def = defineStore().add("a", () => 1);
  assertThrows(
    () => def.override("missing" as never, () => 2 as never),
    Error,
    "Service not defined: missing",
  );

  const sym = Symbol("missing");
  assertThrows(
    () => def.override(sym as never, () => 2 as never),
    Error,
    "Service not defined: Symbol(missing)",
  );

  const childDef = def.finalize().createChild();
  assertThrows(
    () => childDef.override("missing" as never, () => 2 as never),
    Error,
    "Service not defined: missing",
  );
});

Deno.test("child store disposes overridden parent service without disposing parent", () => {
  let parentDisposed = 0;
  let childDisposed = 0;

  const parent = defineStore()
    .add("db", () => ({
      name: "parent",
      [Symbol.dispose]() {
        parentDisposed++;
      },
    }))
    .finalize();

  parent.get("db");

  {
    using child = parent.createChild()
      .override("db", () => ({
        name: "child",
        [Symbol.dispose]() {
          childDisposed++;
        },
      }))
      .finalize();

    const db1 = child.get("db");
    const db2 = child.get("db");
    assertStrictEquals(db1, db2);
    assertEquals(db1.name, "child");
  }

  assertEquals(childDisposed, 1);
  assertEquals(parentDisposed, 0);
  parent[Symbol.dispose]();
  assertEquals(parentDisposed, 1);
});

Deno.test("async service returns identical memoized promise after resolution", async () => {
  let calls = 0;
  const store = defineStore()
    .add("async", () => {
      calls++;
      return Promise.resolve({ value: 42 });
    })
    .finalize();

  const p1 = store.get("async");
  const p2 = store.get("async");
  assertStrictEquals(p1, p2);
  const v1 = await p1;
  const p3 = store.get("async");
  assertStrictEquals(p3, p1);
  assertStrictEquals(await p3, v1);
  assertEquals(calls, 1);

  class CustomPromise<T> extends Promise<T> {}
  const customStore = defineStore()
    .add("custom", () => CustomPromise.resolve(123))
    .finalize();
  const cp1 = customStore.get("custom");
  assert(cp1 instanceof CustomPromise);
  assertEquals(await cp1, 123);
  const cp2 = customStore.get("custom");
  assertStrictEquals(cp2, cp1);
  assert(cp2 instanceof CustomPromise);
});

Deno.test("async rejection evicts immediately so catch-block retry succeeds", async () => {
  let syncRejectCalls = 0;
  let asyncRejectCalls = 0;
  const store = defineStore()
    .add("syncReject", () => {
      syncRejectCalls++;
      if (syncRejectCalls === 1) {
        return Promise.reject(new Error("boom-sync"));
      }
      return Promise.resolve("ok-sync");
    })
    .add("asyncReject", async () => {
      asyncRejectCalls++;
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (asyncRejectCalls === 1) {
        throw new Error("boom-async");
      }
      return "ok-async";
    })
    .finalize();

  let syncRetried: string | undefined;
  try {
    await store.get("syncReject");
  } catch (err) {
    assertEquals((err as Error).message, "boom-sync");
    syncRetried = await store.get("syncReject");
  }
  assertEquals(syncRetried, "ok-sync");
  assertEquals(syncRejectCalls, 2);

  let asyncRetried: string | undefined;
  try {
    await store.get("asyncReject");
  } catch (err) {
    assertEquals((err as Error).message, "boom-async");
    asyncRetried = await store.get("asyncReject");
  }
  assertEquals(asyncRetried, "ok-async");
  assertEquals(asyncRejectCalls, 2);

  // concurrent callers retrying on rejection share a single retry promise
  let concurrentCalls = 0;
  const concurrentStore = defineStore()
    .add("svc", () => {
      concurrentCalls++;
      if (concurrentCalls === 1) {
        return Promise.reject(new Error("boom-concurrent"));
      }
      return Promise.resolve({ id: concurrentCalls });
    })
    .finalize();

  const p1 = concurrentStore.get("svc");
  const p2 = concurrentStore.get("svc");
  const [r1, r2] = await Promise.all([
    p1.catch(() => concurrentStore.get("svc")),
    p2.catch(() => concurrentStore.get("svc")),
  ]);
  assertStrictEquals(r1, r2);
  assertEquals(r1.id, 2);
  assertEquals(concurrentCalls, 2);
});

Deno.test("memoizes undefined and falsy values without re-running factory", () => {
  let undefCalls = 0;
  let nullCalls = 0;
  let zeroCalls = 0;
  let emptyCalls = 0;
  let falseCalls = 0;

  const store = defineStore()
    .add("undef", () => {
      undefCalls++;
      return undefined;
    })
    .add("nil", () => {
      nullCalls++;
      return null;
    })
    .add("zero", () => {
      zeroCalls++;
      return 0;
    })
    .add("empty", () => {
      emptyCalls++;
      return "";
    })
    .add("bool", () => {
      falseCalls++;
      return false;
    })
    .finalize();

  assertStrictEquals(store.get("undef"), undefined);
  assertStrictEquals(store.get("undef"), undefined);
  assertEquals(undefCalls, 1);

  assertStrictEquals(store.get("nil"), null);
  assertStrictEquals(store.get("nil"), null);
  assertEquals(nullCalls, 1);

  assertStrictEquals(store.get("zero"), 0);
  assertStrictEquals(store.get("zero"), 0);
  assertEquals(zeroCalls, 1);

  assertStrictEquals(store.get("empty"), "");
  assertStrictEquals(store.get("empty"), "");
  assertEquals(emptyCalls, 1);

  assertStrictEquals(store.get("bool"), false);
  assertStrictEquals(store.get("bool"), false);
  assertEquals(falseCalls, 1);
});

Deno.test("resolved async service is disposed by sync using and await using", async () => {
  let syncDisposed = 0;
  let asyncDisposed = 0;

  {
    using store = defineStore()
      .add("syncDisposable", () =>
        Promise.resolve({
          [Symbol.dispose]() {
            syncDisposed++;
          },
        }))
      .finalize();
    await store.get("syncDisposable");
  }
  assertEquals(syncDisposed, 1);

  {
    await using store = defineStore()
      .add("asyncDisposable", () =>
        Promise.resolve({
          [Symbol.asyncDispose]() {
            asyncDisposed++;
            return Promise.resolve();
          },
        }))
      .add("syncDisposableInAsync", () =>
        Promise.resolve({
          [Symbol.dispose]() {
            syncDisposed++;
          },
        }))
      .finalize();
    await store.get("asyncDisposable");
    await store.get("syncDisposableInAsync");
  }
  assertEquals(asyncDisposed, 1);
  assertEquals(syncDisposed, 2);

  await assertRejects(
    async () => {
      using store = defineStore()
        .add("asyncOnly", () =>
          Promise.resolve({
            [Symbol.asyncDispose]() {
              return Promise.resolve();
            },
          }))
        .finalize();
      await store.get("asyncOnly");
    },
    Error,
    "Cannot dispose a container containing async disposables. Use `await using` instead of `using`.",
  );
});

Deno.test("circular dependencies throw a clear error and clean up state", async () => {
  // direct self-cycle
  let selfShouldCycle = true;
  const selfStore = defineStore()
    .add("a", (store): string => {
      if (selfShouldCycle) {
        return (store as Store<{ a: string }>).get("a");
      }
      return "ok";
    })
    .finalize();

  assertThrows(
    () => selfStore.get("a"),
    Error,
    "Circular dependency detected: a",
  );
  // sentinel is cleaned up on error so a later retry works
  selfShouldCycle = false;
  assertEquals(selfStore.get("a"), "ok");

  // indirect cycle (a -> b -> c -> a)
  let indirectShouldCycle = true;
  const indirectStore = defineStore()
    .add("a", (store): string => (store as Store<any>).get("b"))
    .add("b", (store): string => (store as Store<any>).get("c"))
    .add("c", (store): string => {
      if (indirectShouldCycle) {
        return store.get("a");
      }
      return "resolved";
    })
    .finalize();

  assertThrows(
    () => indirectStore.get("a"),
    Error,
    "Circular dependency detected: a",
  );
  indirectShouldCycle = false;
  assertEquals(indirectStore.get("a"), "resolved");

  // async circular dependency (re-entered before first await) rejects cleanly and recovers
  let asyncShouldCycle = true;
  const asyncCycleStore = defineStore()
    .add(
      "a",
      async (store): Promise<string> =>
        await (store as Store<{ b: Promise<string> }>).get("b"),
    )
    .add(
      "b",
      async (store): Promise<string> => {
        if (asyncShouldCycle) {
          return await store.get("a");
        }
        return "async-ok";
      },
    )
    .finalize();

  await assertRejects(
    () => asyncCycleStore.get("a"),
    Error,
    "Circular dependency detected: a",
  );
  asyncShouldCycle = false;
  assertEquals(await asyncCycleStore.get("a"), "async-ok");

  // type-checked cycle via override on both memoized and transient services
  const overrideCycleDef = defineStore()
    .add("m", () => "orig")
    .addTransient("t", () => "orig");
  const memoizedOverrideCycle = overrideCycleDef
    .override("m", (store) => store.get("m"))
    .finalize();
  assertThrows(
    () => memoizedOverrideCycle.get("m"),
    Error,
    "Circular dependency detected: m",
  );
  const transientOverrideCycle = overrideCycleDef
    .override("t", (store) => store.get("t"))
    .finalize();
  assertThrows(
    () => transientOverrideCycle.get("t"),
    Error,
    "Circular dependency detected: t",
  );

  // mixed memoized -> transient -> memoized cycle
  const mixedStore = defineStore()
    .add("m", (store): string => (store as Store<any>).get("t"))
    .addTransient("t", (store): string => store.get("m"))
    .finalize();
  assertThrows(
    () => mixedStore.get("m"),
    Error,
    "Circular dependency detected: m",
  );

  // factory catching cycle error and returning fallback leaves store clean
  const fallbackStore = defineStore()
    .add("a", (store): string => {
      try {
        return (store as Store<any>).get("b");
      } catch {
        return "fallback-a";
      }
    })
    .add("b", (store): string => `b(${store.get("a")})`)
    .finalize();
  assertEquals(fallbackStore.get("a"), "fallback-a");
  assertEquals(fallbackStore.get("b"), "b(fallback-a)");

  // symbol key formats cleanly in cycle error
  const sym = Symbol("cycle");
  const symStore = defineStore()
    .add(sym as any, (store): unknown => store.get(sym as never))
    .finalize();
  assertThrows(
    () => symStore.get(sym as never),
    Error,
    "Circular dependency detected: Symbol(cycle)",
  );

  // cross-store cycle (parent -> child -> parent)
  const crossParent = defineStore()
    .add("p", (): string => childRef.get("c"))
    .finalize();
  const childRef: Store<{ p: string; c: string }> = crossParent.createChild()
    .add("c", (store): string => store.get("p"))
    .finalize();
  assertThrows(
    () => childRef.get("p"),
    Error,
    "Circular dependency detected: p",
  );
});

Deno.test("child override delegating to parent with same key does not false-positive", () => {
  const parent = defineStore()
    .add("svc", () => "base")
    .finalize();

  const child = parent.createChild()
    .override("svc", () => `wrapped(${parent.get("svc")})`)
    .finalize();

  assertEquals(child.get("svc"), "wrapped(base)");
  assertEquals(parent.get("svc"), "base");
});

Deno.test("parent store memoizes undefined across hierarchy", () => {
  let parentCalls = 0;
  let childCalls = 0;
  const grandparent = defineStore()
    .add("opt", () => {
      parentCalls++;
      return undefined;
    })
    .add("overridden", (): string | undefined => "base")
    .finalize();

  const parent = grandparent.createChild()
    .override("overridden", () => {
      childCalls++;
      return undefined;
    })
    .finalize();

  const child = parent.createChild().finalize();

  assertStrictEquals(child.get("opt"), undefined);
  assertStrictEquals(child.get("opt"), undefined);
  assertEquals(parentCalls, 1);

  assertStrictEquals(child.get("overridden"), undefined);
  assertStrictEquals(child.get("overridden"), undefined);
  assertEquals(childCalls, 1);
});

Deno.test("synchronous factory error cleans up state so retry succeeds", () => {
  let attempts = 0;
  const store = defineStore()
    .add("flaky", () => {
      attempts++;
      if (attempts === 1) {
        throw new Error("init failed");
      }
      return { ok: true };
    })
    .finalize();

  assertThrows(() => store.get("flaky"), Error, "init failed");
  const result = store.get("flaky");
  assertEquals(result, { ok: true });
  assertStrictEquals(store.get("flaky"), result);
  assertEquals(attempts, 2);
});

Deno.test("deep parent-child hierarchy lookup and parent store binding", () => {
  let rootFactoryStore: unknown;
  let rootCalls = 0;
  const root = defineStore()
    .add("root", (store) => {
      rootCalls++;
      rootFactoryStore = store;
      return { name: "root" };
    })
    .finalize();

  let current: Store<any> = root;
  for (let i = 0; i < 50; i++) {
    const level = i;
    current = current.createChild()
      .add(`level_${level}`, () => level)
      .finalize();
  }

  assert(current.has("root"));
  assert(current.has("level_0"));
  assert(current.has("level_49"));
  assertEquals(current.has("missing"), false);

  const rootVal = current.get("root");
  assertEquals(rootVal, { name: "root" });
  assertStrictEquals(rootFactoryStore, root);
  assertStrictEquals(root.get("root"), rootVal);
  assertEquals(rootCalls, 1);

  assertEquals(current.get("level_0"), 0);
  assertEquals(current.get("level_49"), 49);
  assertThrows(
    () => current.get("missing"),
    Error,
    "Store did not contain key: missing",
  );
});

Deno.test("dispose handles null, undefined, primitives, NaN, and disposable functions", async () => {
  let fnDisposed = 0;
  let asyncFnDisposed = 0;
  let nanCalls = 0;
  const makeDef = () =>
    defineStore()
      .add("nil", () => null)
      .add("undef", () => undefined)
      .add("num", () => 42)
      .add("nan", () => {
        nanCalls++;
        return NaN;
      })
      .add("big", () => 10n)
      .add("str", () => "hello")
      .add("bool", () => false)
      .add("sym", () => Symbol("s"))
      .add("nonFnDispose", () => ({
        [Symbol.dispose]: "not-a-function",
        [Symbol.asyncDispose]: 123,
      }))
      .add("asyncUndef", () => Promise.resolve(undefined))
      .add("asyncNull", () => Promise.resolve(null))
      .add("fn", () =>
        Object.assign(() => {}, {
          [Symbol.dispose]() {
            fnDisposed++;
          },
        }));

  const syncStore = makeDef().finalize();
  syncStore.get("nil");
  syncStore.get("undef");
  syncStore.get("num");
  syncStore.get("nan");
  syncStore.get("big");
  syncStore.get("str");
  syncStore.get("bool");
  syncStore.get("sym");
  syncStore.get("nonFnDispose");
  await syncStore.get("asyncUndef");
  await syncStore.get("asyncNull");
  syncStore.get("fn");
  syncStore[Symbol.dispose]();
  assertEquals(fnDisposed, 1);
  // NaN was evicted during sync dispose
  syncStore.get("nan");
  assertEquals(nanCalls, 2);

  const asyncStore = makeDef()
    .add("asyncFn", () =>
      Object.assign(() => {}, {
        [Symbol.asyncDispose]() {
          asyncFnDisposed++;
          return Promise.resolve();
        },
      }))
    .finalize();
  asyncStore.get("nil");
  asyncStore.get("undef");
  asyncStore.get("num");
  asyncStore.get("nan");
  asyncStore.get("big");
  asyncStore.get("str");
  asyncStore.get("bool");
  asyncStore.get("sym");
  asyncStore.get("nonFnDispose");
  await asyncStore.get("asyncUndef");
  await asyncStore.get("asyncNull");
  asyncStore.get("fn");
  asyncStore.get("asyncFn");
  await asyncStore[Symbol.asyncDispose]();
  assertEquals(fnDisposed, 2);
  assertEquals(asyncFnDisposed, 1);
  // NaN was evicted during async dispose
  asyncStore.get("nan");
  assertEquals(nanCalls, 4);

  // empty store disposal is a clean no-op
  const empty = defineStore().finalize();
  empty[Symbol.dispose]();
  await empty[Symbol.asyncDispose]();
});

Deno.test("dispose runs in reverse dependency order for sync and async services", async () => {
  const syncOrder: string[] = [];
  {
    using store = defineStore()
      .add("db", () => ({
        isOpen: true,
        [Symbol.dispose]() {
          syncOrder.push("db");
          this.isOpen = false;
        },
      }))
      .add("userService", (store) => {
        const db = store.get("db");
        return {
          [Symbol.dispose]() {
            // db must still be open and accessible while dependent disposes
            assert(db.isOpen);
            assertStrictEquals(store.get("db"), db);
            syncOrder.push("userService");
          },
        };
      })
      .finalize();
    // trigger transitive creation via dependent directly
    store.get("userService");
  }
  assertEquals(syncOrder, ["userService", "db"]);

  // numeric-string keys also follow reverse creation order
  const numericOrder: string[] = [];
  {
    using store = defineStore()
      .add("2", () => ({
        [Symbol.dispose]() {
          numericOrder.push("2");
        },
      }))
      .add("0", () => ({
        [Symbol.dispose]() {
          numericOrder.push("0");
        },
      }))
      .add("1", () => ({
        [Symbol.dispose]() {
          numericOrder.push("1");
        },
      }))
      .finalize();
    store.get("2");
    store.get("0");
    store.get("1");
  }
  assertEquals(numericOrder, ["1", "0", "2"]);

  // async disposal awaits dependent completely before starting dependency disposal
  const asyncOrder: string[] = [];
  {
    await using store = defineStore()
      .add("db", async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
        return {
          async [Symbol.asyncDispose]() {
            asyncOrder.push("db:start");
            await new Promise((resolve) => setTimeout(resolve, 0));
            asyncOrder.push("db:end");
          },
        };
      })
      .add("userService", async (store) => {
        // await before requesting dependency to verify completion ordering
        await new Promise((resolve) => setTimeout(resolve, 0));
        await store.get("db");
        return {
          async [Symbol.asyncDispose]() {
            asyncOrder.push("userService:start");
            await new Promise((resolve) => setTimeout(resolve, 5));
            asyncOrder.push("userService:end");
          },
        };
      })
      .finalize();
    await store.get("userService");
  }
  assertEquals(asyncOrder, [
    "userService:start",
    "userService:end",
    "db:start",
    "db:end",
  ]);
});

Deno.test("dispose continues disposing remaining services when errors occur", async () => {
  // sync: single error still disposes other services
  const syncDisposed: string[] = [];
  assertThrows(
    () => {
      using store = defineStore()
        .add("a", () => ({
          [Symbol.dispose]() {
            syncDisposed.push("a");
          },
        }))
        .add("b", () => ({
          [Symbol.dispose]() {
            syncDisposed.push("b");
            throw new Error("b failed");
          },
        }))
        .add("c", () => ({
          [Symbol.dispose]() {
            syncDisposed.push("c");
          },
        }))
        .finalize();
      store.get("a");
      store.get("b");
      store.get("c");
    },
    Error,
    "b failed",
  );
  assertEquals(syncDisposed, ["c", "b", "a"]);

  // sync: multiple errors aggregate into AggregateError
  const multiSyncDisposed: string[] = [];
  const syncErr = assertThrows(
    () => {
      using store = defineStore()
        .add("a", () => ({
          [Symbol.dispose]() {
            multiSyncDisposed.push("a");
            throw new Error("a failed");
          },
        }))
        .add("b", () => ({
          [Symbol.dispose]() {
            multiSyncDisposed.push("b");
            throw new Error("b failed");
          },
        }))
        .finalize();
      store.get("a");
      store.get("b");
    },
    AggregateError,
  );
  assertEquals(multiSyncDisposed, ["b", "a"]);
  assertEquals(syncErr.errors.map((e: Error) => e.message), [
    "b failed",
    "a failed",
  ]);

  // sync dispose with async-only disposables still disposes sync ones and allows recovery
  let syncCount = 0;
  let asyncCount = 0;
  const mixedStore = defineStore()
    .add("sync", () => ({
      [Symbol.dispose]() {
        syncCount++;
      },
    }))
    .add("async1", () => ({
      [Symbol.asyncDispose]() {
        asyncCount++;
        return Promise.resolve();
      },
    }))
    .add("async2", () => ({
      [Symbol.asyncDispose]() {
        asyncCount++;
        return Promise.resolve();
      },
    }))
    .finalize();
  mixedStore.get("sync");
  mixedStore.get("async1");
  mixedStore.get("async2");

  assertThrows(
    () => mixedStore[Symbol.dispose](),
    Error,
    "Cannot dispose a container containing async disposables. Use `await using` instead of `using`.",
  );
  assertEquals(syncCount, 1);
  assertEquals(asyncCount, 0);

  // recovery disposes only the remaining async disposables
  await mixedStore[Symbol.asyncDispose]();
  assertEquals(syncCount, 1);
  assertEquals(asyncCount, 2);

  // sync dispose with both a throwing sync disposable and async-only disposable aggregates both and allows recovery
  let recoveredAsync = 0;
  const throwingMixed = defineStore()
    .add("asyncOnly", () => ({
      [Symbol.asyncDispose]() {
        recoveredAsync++;
        return Promise.resolve();
      },
    }))
    .add("badSync", () => ({
      [Symbol.dispose]() {
        throw new Error("sync exploded");
      },
    }))
    .finalize();
  throwingMixed.get("asyncOnly");
  throwingMixed.get("badSync");
  const mixedErr = assertThrows(
    () => throwingMixed[Symbol.dispose](),
    AggregateError,
  );
  assertEquals(mixedErr.errors.map((e: Error) => e.message), [
    "sync exploded",
    "Cannot dispose a container containing async disposables. Use `await using` instead of `using`.",
  ]);
  await throwingMixed[Symbol.asyncDispose]();
  assertEquals(recoveredAsync, 1);

  // single error in async dispose is rethrown directly (not AggregateError)
  const singleAsyncErr = await assertRejects(
    async () => {
      await using store = defineStore()
        .add("a", () => ({
          [Symbol.asyncDispose]() {
            throw new Error("sync throw inside asyncDispose");
          },
        }))
        .finalize();
      store.get("a");
    },
    Error,
    "sync throw inside asyncDispose",
  );
  assertEquals(singleAsyncErr instanceof AggregateError, false);

  // getters are read once and throwing getters do not prevent remaining disposals
  let syncGetterReads = 0;
  let asyncGetterReads = 0;
  const getterDisposed: string[] = [];
  const syncGetterStore = defineStore()
    .add("ok", () => ({
      get [Symbol.dispose]() {
        syncGetterReads++;
        return () => {
          getterDisposed.push("ok");
        };
      },
    }))
    .add("badGetter", () => ({
      get [Symbol.dispose]() {
        throw new Error("bad sync getter");
      },
    }))
    .finalize();
  syncGetterStore.get("ok");
  syncGetterStore.get("badGetter");
  assertThrows(
    () => syncGetterStore[Symbol.dispose](),
    Error,
    "bad sync getter",
  );
  assertEquals(syncGetterReads, 1);
  assertEquals(getterDisposed, ["ok"]);

  const asyncGetterStore = defineStore()
    .add("ok", () => ({
      get [Symbol.asyncDispose]() {
        asyncGetterReads++;
        return () => {
          getterDisposed.push("ok-async");
          return Promise.resolve();
        };
      },
    }))
    .add("badGetter", () => ({
      get [Symbol.asyncDispose]() {
        throw new Error("bad async getter");
      },
    }))
    .finalize();
  asyncGetterStore.get("ok");
  asyncGetterStore.get("badGetter");
  await assertRejects(
    () => asyncGetterStore[Symbol.asyncDispose](),
    Error,
    "bad async getter",
  );
  assertEquals(asyncGetterReads, 1);
  assertEquals(getterDisposed, ["ok", "ok-async"]);

  // async dispose continues when sync or async disposals throw
  const asyncDisposed: string[] = [];
  const asyncErr = await assertRejects(
    async () => {
      await using store = defineStore()
        .add("a", () => ({
          [Symbol.asyncDispose]() {
            asyncDisposed.push("a");
            return Promise.reject(new Error("a async failed"));
          },
        }))
        .add("b", () => ({
          [Symbol.dispose]() {
            asyncDisposed.push("b");
            throw new Error("b sync failed");
          },
        }))
        .add("c", () => ({
          [Symbol.asyncDispose]() {
            asyncDisposed.push("c");
            return Promise.resolve();
          },
        }))
        .finalize();
      store.get("a");
      store.get("b");
      store.get("c");
    },
    AggregateError,
  );
  assertEquals(asyncDisposed, ["c", "b", "a"]);
  assertEquals(asyncErr.errors.map((e: Error) => e.message), [
    "b sync failed",
    "a async failed",
  ]);
});

Deno.test("async dispose settles in-flight services and preserves LIFO order", async () => {
  let disposed = 0;
  let asyncDisposed = 0;
  let otherDisposed = 0;
  {
    await using store = defineStore()
      .add("inflight", async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return {
          [Symbol.dispose]() {
            disposed++;
          },
        };
      })
      .add("inflightAsync", async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return {
          [Symbol.asyncDispose]() {
            asyncDisposed++;
            return Promise.resolve();
          },
        };
      })
      .add("failingInflight", async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        throw new Error("factory failed");
      })
      .add("sync", () => ({
        [Symbol.dispose]() {
          otherDisposed++;
        },
      }))
      .finalize();

    // start async services without awaiting before scope exit
    store.get("inflight");
    store.get("inflightAsync");
    store.get("failingInflight");
    store.get("sync");
  }
  assertEquals(disposed, 1);
  assertEquals(asyncDisposed, 1);
  assertEquals(otherDisposed, 1);

  // in-flight dependent whose dependency already resolved disposes dependent first
  const order1: string[] = [];
  {
    await using store = defineStore()
      .add("db", () =>
        Promise.resolve({
          isOpen: true,
          [Symbol.dispose]() {
            order1.push("db");
            this.isOpen = false;
          },
        }))
      .add("userService", async (store) => {
        const db = await store.get("db");
        await new Promise((resolve) => setTimeout(resolve, 10));
        assert(db.isOpen);
        return {
          [Symbol.dispose]() {
            assert(db.isOpen);
            order1.push("userService");
          },
        };
      })
      .finalize();

    store.get("userService");
    // let db resolve while userService is still initializing
    await store.get("db");
  }
  assertEquals(order1, ["userService", "db"]);

  // in-flight service that lazily creates a dependency after disposal starts disposes both in LIFO order
  const order2: string[] = [];
  {
    await using store = defineStore()
      .add("db", async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return {
          [Symbol.dispose]() {
            order2.push("db");
          },
        };
      })
      .add("userService", async (store) => {
        // delay so disposal starts before db is even requested
        await new Promise((resolve) => setTimeout(resolve, 5));
        await store.get("db");
        return {
          [Symbol.dispose]() {
            order2.push("userService");
          },
        };
      })
      .finalize();

    store.get("userService");
  }
  assertEquals(order2, ["userService", "db"]);

  // sync dispose errors on pending async service and allows recovery via async dispose
  let pendingSyncDisposed = 0;
  let pendingAsyncDisposed = 0;
  const pendingStore = defineStore()
    .add("sync", () => ({
      [Symbol.dispose]() {
        pendingSyncDisposed++;
      },
    }))
    .add("pending", async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return {
        [Symbol.dispose]() {
          pendingAsyncDisposed++;
        },
      };
    })
    .finalize();
  pendingStore.get("sync");
  pendingStore.get("pending");

  assertThrows(
    () => pendingStore[Symbol.dispose](),
    Error,
    "Cannot dispose a container containing pending async services. Use `await using` instead of `using`.",
  );
  assertEquals(pendingSyncDisposed, 1);
  assertEquals(pendingAsyncDisposed, 0);

  await pendingStore[Symbol.asyncDispose]();
  assertEquals(pendingSyncDisposed, 1);
  assertEquals(pendingAsyncDisposed, 1);
});

Deno.test("dispose is idempotent, guards re-entrancy, and coalesces concurrent async disposals", async () => {
  let syncCount = 0;
  const syncStore = defineStore()
    .add("a", () => ({
      [Symbol.dispose]() {
        syncCount++;
      },
    }))
    .finalize();
  syncStore.get("a");
  syncStore[Symbol.dispose]();
  syncStore[Symbol.dispose]();
  assertEquals(syncCount, 1);

  // re-entrant sync dispose preserves LIFO order and rejects concurrent async dispose
  const reentrantOrder: string[] = [];
  let asyncDuringSyncErr: Error | undefined;
  const reentrantStore = defineStore()
    .add("db", () => ({
      [Symbol.dispose]() {
        reentrantOrder.push("db");
      },
    }))
    .add("svc", (store) => {
      store.get("db");
      return {
        [Symbol.dispose]() {
          reentrantOrder.push("svc:start");
          store[Symbol.dispose]();
          store[Symbol.asyncDispose]().catch((err) => {
            asyncDuringSyncErr = err;
          });
          reentrantOrder.push("svc:end");
        },
      };
    })
    .finalize();
  reentrantStore.get("svc");
  reentrantStore[Symbol.dispose]();
  await Promise.resolve();
  assertEquals(reentrantOrder, ["svc:start", "svc:end", "db"]);
  assertEquals(
    asyncDuringSyncErr?.message,
    "Cannot asynchronously dispose a store while synchronous disposal is in progress.",
  );

  // re-entrant getter does not stack-overflow
  let getterDisposeCalls = 0;
  const reentrantGetterStore = defineStore()
    .add("a", (store) => ({
      get [Symbol.dispose]() {
        store[Symbol.dispose]();
        return () => {
          getterDisposeCalls++;
        };
      },
    }))
    .finalize();
  reentrantGetterStore.get("a");
  reentrantGetterStore[Symbol.dispose]();
  assertEquals(getterDisposeCalls, 1);

  // concurrent async dispose calls coalesce and reject sync dispose while in progress
  const order: string[] = [];
  const asyncStore = defineStore()
    .add("db", () => ({
      async [Symbol.asyncDispose]() {
        order.push("db:start");
        await new Promise((resolve) => setTimeout(resolve, 5));
        order.push("db:end");
      },
    }))
    .add("svc", (store) => {
      store.get("db");
      return {
        async [Symbol.asyncDispose]() {
          order.push("svc:start");
          await new Promise((resolve) => setTimeout(resolve, 10));
          order.push("svc:end");
        },
      };
    })
    .finalize();
  asyncStore.get("svc");

  const p1 = asyncStore[Symbol.asyncDispose]();
  const p2 = asyncStore[Symbol.asyncDispose]();
  assertStrictEquals(p1, p2);
  assertThrows(
    () => asyncStore[Symbol.dispose](),
    Error,
    "Cannot synchronously dispose a store while async disposal is in progress.",
  );
  await Promise.all([p1, p2]);
  // subsequent call is a no-op
  await asyncStore[Symbol.asyncDispose]();
  assertEquals(order, ["svc:start", "svc:end", "db:start", "db:end"]);

  // sync-only asyncDispose clears #disposePromise synchronously so same-tick reuse disposes
  let sameTickDisposed = 0;
  const sameTickStore = defineStore()
    .add("a", () => ({
      [Symbol.dispose]() {
        sameTickDisposed++;
      },
    }))
    .finalize();
  sameTickStore.get("a");
  const firstPromise = sameTickStore[Symbol.asyncDispose]();
  sameTickStore.get("a");
  const secondPromise = sameTickStore[Symbol.asyncDispose]();
  await Promise.all([firstPromise, secondPromise]);
  assertEquals(sameTickDisposed, 2);

  // sync re-entrancy inside asyncDispose returns the active promise instead of double-disposing
  const syncInAsyncOrder: string[] = [];
  const syncInAsyncStore = defineStore()
    .add("db", () => ({
      [Symbol.dispose]() {
        syncInAsyncOrder.push("db");
      },
    }))
    .add("svc", (store) => {
      store.get("db");
      return {
        [Symbol.dispose]() {
          syncInAsyncOrder.push("svc:start");
          // re-entrant call before any await sees active #disposePromise
          store[Symbol.asyncDispose]();
          syncInAsyncOrder.push("svc:end");
        },
      };
    })
    .finalize();
  syncInAsyncStore.get("svc");
  await syncInAsyncStore[Symbol.asyncDispose]();
  assertEquals(syncInAsyncOrder, ["svc:start", "svc:end", "db"]);

  // coalesced concurrent asyncDispose resets #disposePromise even after rejection
  let failOnce = true;
  let resetDisposed = 0;
  const rejectingStore = defineStore()
    .add("a", () => ({
      async [Symbol.asyncDispose]() {
        await new Promise((resolve) => setTimeout(resolve, 5));
        resetDisposed++;
        if (failOnce) {
          failOnce = false;
          throw new Error("dispose failed");
        }
      },
    }))
    .finalize();
  rejectingStore.get("a");
  const rp1 = rejectingStore[Symbol.asyncDispose]();
  const rp2 = rejectingStore[Symbol.asyncDispose]();
  assertStrictEquals(rp1, rp2);
  await assertRejects(() => rp1, Error, "dispose failed");
  await assertRejects(() => rp2, Error, "dispose failed");
  // reuse and dispose again succeeds
  rejectingStore.get("a");
  await rejectingStore[Symbol.asyncDispose]();
  assertEquals(resetDisposed, 2);
});
