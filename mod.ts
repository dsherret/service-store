/** A store which contains memoized instances. */
export class Store<TServices extends object>
  implements Disposable, AsyncDisposable {
  readonly #memoizedValues = new Map<
    PropertyKey,
    {
      promisify?: true;
      value: unknown;
    }
  >();
  readonly #factories: ReadonlyMap<PropertyKey, FactoryEntry>;
  readonly #overrides: ReadonlyMap<
    PropertyKey,
    (store: Store<any>) => unknown
  >;
  readonly #parent?: Store<object>;

  /** @ignore */
  constructor(
    factories: ReadonlyMap<
      PropertyKey,
      {
        readonly factory: (store: Store<any>) => unknown;
        readonly transient: boolean;
      }
    >,
    parent: Store<object> | undefined,
    overrides: ReadonlyMap<PropertyKey, (store: Store<any>) => unknown>,
  ) {
    this.#factories = factories;
    this.#parent = parent;
    this.#overrides = overrides;
  }

  /**
   * Synchronously disposes all disposable services in the store.
   *
   * @remarks This will error if any async disposable services are
   * in the store (unless they're also disposable).
   */
  [Symbol.dispose]() {
    for (const { value } of this.#memoizedValues.values() as Iterable<any>) {
      if (value[Symbol.dispose] instanceof Function) {
        value[Symbol.dispose]();
      } else if (value[Symbol.asyncDispose] instanceof Function) {
        throw new Error(
          "Cannot dispose a container containing async disposables. Use `await using` instead of `using`.",
        );
      }
    }
  }

  /**
   * Asynchronously disposes all disposable and async disposable services
   * in the store.
   */
  async [Symbol.asyncDispose]() {
    const pendingPromises = [];
    for (const { value } of this.#memoizedValues.values() as Iterable<any>) {
      // prefer async
      if (value[Symbol.asyncDispose] instanceof Function) {
        pendingPromises.push(value[Symbol.asyncDispose]());
      } else if (value[Symbol.dispose] instanceof Function) {
        value[Symbol.dispose]();
      }
    }
    await Promise.all(pendingPromises);
  }

  /** Gets if the store has a service with the provided name. */
  has<TName extends keyof TServices>(name: TName): boolean {
    return this.#overrides.has(name) ||
      this.#factories.has(name) ||
      (this.#parent?.has(name as any as never) ?? false);
  }

  /**
   * Gets a service at the provided key.
   *
   * @remarks Throws if the service is not in the store.
   */
  get<TName extends keyof TServices>(
    name: TName,
  ): TServices[TName] {
    // Check for override first - highest priority
    const overrideFactory = this.#overrides.get(name);
    if (overrideFactory != null) {
      const value = overrideFactory(this);
      return value as any;
    }

    // Check memorized values next - but only if there's no override
    const entry = this.#memoizedValues.get(name);
    if (entry != null) {
      if (entry.promisify) {
        return Promise.resolve(entry.value) as any;
      } else {
        return entry.value as any;
      }
    } else {
      const factoryEntry = this.#factories.get(name);
      if (factoryEntry == null) {
        if (this.#parent?.has(name as any as never)) {
          return this.#parent.get(name as any as never);
        } else {
          throw new Error(`Store did not contain key: ${String(name)}`);
        }
      }
      const { factory, transient } = factoryEntry;
      const value = factory(this);
      if (transient) {
        return value as any;
      }
      if (value instanceof Promise) {
        value.then((value) => {
          this.#memoizedValues.set(name, {
            promisify: true,
            value,
          });
        }).catch((_err) => {
          // remove the promise on error
          this.#memoizedValues.delete(name);
        });
      }
      this.#memoizedValues.set(name, {
        value,
      });
      return value as any;
    }
  }

  /**
   * Creates a child store definition from the current store.
   *
   * This is useful for sharing instances in the current store
   * with a child store definition which can then have multiple
   * stores created from it.
   *
   * For example, say you're creating an http server. It can be
   * useful to have certain services alive for the duration of
   * the application and only certain services alive per request.
   * To achieve this, an application store can be made and from
   * that a child "request store definition" with its request-only
   * services. When a request comes in, a store can be created
   * specifically for that request.
   */
  createChild(): StoreDefinition<TServices> {
    return new StoreDefinition(EMPTY_MAP, this as any, EMPTY_MAP);
  }
}

/** A definition of factory functions which can be used to create a store. */
export class StoreDefinition<TServices extends object> {
  readonly #factories: ReadonlyMap<PropertyKey, FactoryEntry>;
  readonly #overrides: ReadonlyMap<
    PropertyKey,
    (store: Store<any>) => unknown
  >;
  readonly #parentStore: Store<object> | undefined;

  /** @ignore */
  constructor(
    factories: ReadonlyMap<
      PropertyKey,
      {
        readonly factory: (store: Store<any>) => unknown;
        readonly transient: boolean;
      }
    >,
    parentStore: Store<object> | undefined,
    overrides: ReadonlyMap<PropertyKey, (store: Store<any>) => unknown>,
  ) {
    if (arguments.length !== 3) {
      throw new Error("Use the `defineStore` export instead.");
    }
    this.#factories = factories;
    this.#parentStore = parentStore;
    this.#overrides = overrides;
  }

  /** Adds a service factory to the store definition at the provided key. */
  add<TName extends string, TType>(
    name: TName,
    value: (services: Store<TServices>) => TType,
  ): StoreDefinition<TServices & { [P in TName]: TType }> {
    return this.#add(name, value, false);
  }

  /**
   * Adds a transient service to the store. These services will
   * be created each time they're requested instead of being
   * memoized.
   */
  addTransient<TName extends string, TType>(
    name: TName,
    value: (services: Store<TServices>) => TType,
  ): StoreDefinition<TServices & { [P in TName]: TType }> {
    return this.#add(name, value, true);
  }

  /**
   * Overrides an existing service factory in the store definition.
   * This is useful for testing where you want to replace a service
   * with a mock or test implementation.
   */
  override<TName extends keyof TServices>(
    name: TName,
    value: (services: Store<TServices>) => TServices[TName],
  ): StoreDefinition<TServices> {
    const overrides = new Map(this.#overrides);
    overrides.set(name, value);
    return new StoreDefinition(
      this.#factories,
      this.#parentStore,
      overrides,
    ) as any;
  }

  /** Create the store. */
  finalize(): Store<TServices> {
    return new Store(this.#factories, this.#parentStore, this.#overrides);
  }

  #add<TName extends string, TType>(
    name: TName,
    value: (services: Store<TServices>) => TType,
    transient: boolean,
  ): StoreDefinition<TServices & { [P in TName]: TType }> {
    if (this.#factories.has(name) || this.#parentStore?.has(name as never)) {
      throw new Error(`Service already defined: ${String(name)}`);
    }
    const factories = new Map(this.#factories);
    factories.set(name, { factory: value, transient });
    return new StoreDefinition(
      factories,
      this.#parentStore,
      this.#overrides,
    ) as any;
  }
}

/** Extracts all service keys from a Store or StoreDefinition as a union type. */
export type GetStoreKeys<T> = T extends Store<infer TServices> ? keyof TServices
  : T extends StoreDefinition<infer TServices> ? keyof TServices
  : never;

/** Extracts the service type for a given key from a Store or StoreDefinition. */
export type GetServiceType<T, K extends GetStoreKeys<T>> = T extends
  Store<infer TServices> ? K extends keyof TServices ? TServices[K] : never
  : T extends StoreDefinition<infer TServices>
    ? K extends keyof TServices ? TServices[K] : never
  : never;

/**
 * Start for defining a store definition and eventually
 * creating a store.
 *
 * ```ts
 * const storeDef = defineStore()
 *   .add("db", () => createDb())
 *   .add("userService", (store) => new UserService(store.get("db")));
 * const store = storeDef.finalize();
 * const userService = store.get("userService");
 * ```
 */
export function defineStore(): StoreDefinition<object> {
  return new StoreDefinition(EMPTY_MAP, undefined, EMPTY_MAP);
}

const EMPTY_MAP: ReadonlyMap<PropertyKey, never> = new Map<
  PropertyKey,
  never
>();

interface FactoryEntry {
  readonly factory: (store: Store<any>) => unknown;
  readonly transient: boolean;
}
