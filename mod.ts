// declared before Store so Store's static block can initialize it without hitting TDZ
let getFactoryEntryFromStore: (
  store: Store<object>,
  name: PropertyKey,
) => FactoryEntry | undefined;

/** A store which contains memoized instances. */
export class Store<TServices extends object>
  implements Disposable, AsyncDisposable {
  readonly #memoizedValues = new Map<PropertyKey, unknown>();
  #resolvedAsyncValues?: Map<PropertyKey, unknown>;
  #creating?: Set<PropertyKey>;
  readonly #factories: ReadonlyMap<PropertyKey, FactoryEntry>;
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
  ) {
    this.#factories = factories;
    this.#parent = parent;
  }

  /**
   * Synchronously disposes all disposable services in the store.
   *
   * @remarks This will error if any async disposable services are
   * in the store (unless they're also disposable).
   */
  [Symbol.dispose]() {
    for (const [key, rawValue] of this.#memoizedValues) {
      const value: any = this.#resolvedAsyncValues?.has(key)
        ? this.#resolvedAsyncValues.get(key)
        : rawValue;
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
    for (const [key, rawValue] of this.#memoizedValues) {
      const value: any = this.#resolvedAsyncValues?.has(key)
        ? this.#resolvedAsyncValues.get(key)
        : rawValue;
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
    return this.#factories.has(name) ||
      (this.#parent != null &&
        getFactoryEntryFromStore(this.#parent, name) != null);
  }

  /**
   * Gets a service at the provided key.
   *
   * @remarks Throws if the service is not in the store.
   */
  get<TName extends keyof TServices>(
    name: TName,
  ): TServices[TName] {
    if (this.#memoizedValues.size > 0) {
      const memoized = this.#memoizedValues.get(name);
      if (memoized !== undefined || this.#memoizedValues.has(name)) {
        return memoized as any;
      }
    }
    const factoryEntry = this.#factories.get(name);
    if (factoryEntry != null) {
      return this.#createService(name, factoryEntry) as any;
    }
    return this.#getFromParent(name) as any;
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
    return new StoreDefinition(EMPTY_MAP, this as any);
  }

  #getFromParent(name: PropertyKey): unknown {
    let current = this.#parent;
    while (current != null) {
      if (current.#memoizedValues.size > 0) {
        const memoized = current.#memoizedValues.get(name);
        if (memoized !== undefined || current.#memoizedValues.has(name)) {
          return memoized;
        }
      }
      const factoryEntry = current.#factories.get(name);
      if (factoryEntry != null) {
        return current.#createService(name, factoryEntry);
      }
      current = current.#parent;
    }
    throw new Error(`Store did not contain key: ${String(name)}`);
  }

  #createService(name: PropertyKey, factoryEntry: FactoryEntry): unknown {
    const creating = (this.#creating ??= new Set());
    if (creating.has(name)) {
      throw new Error(`Circular dependency detected: ${String(name)}`);
    }
    creating.add(name);
    let value: unknown;
    try {
      const { factory } = factoryEntry;
      value = factory(this);
    } finally {
      creating.delete(name);
    }
    if (factoryEntry.transient) {
      return value;
    }
    this.#memoizedValues.set(name, value);
    if (value instanceof Promise) {
      value.then(
        (resolved) => {
          if (this.#memoizedValues.get(name) === value) {
            this.#resolvedAsyncValues ??= new Map();
            this.#resolvedAsyncValues.set(name, resolved);
          }
        },
        () => {
          // remove the promise on error
          if (this.#memoizedValues.get(name) === value) {
            this.#memoizedValues.delete(name);
          }
        },
      );
    }
    return value;
  }

  static {
    getFactoryEntryFromStore = (store, name) => {
      let current: Store<object> | undefined = store;
      while (current != null) {
        const entry = current.#factories.get(name);
        if (entry != null) {
          return entry;
        }
        current = current.#parent;
      }
      return undefined;
    };
  }
}

/** A definition of factory functions which can be used to create a store. */
export class StoreDefinition<TServices extends object> {
  readonly #factories: ReadonlyMap<PropertyKey, FactoryEntry>;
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
  ) {
    if (arguments.length !== 2) {
      throw new Error("Use the `defineStore` export instead.");
    }
    this.#factories = factories;
    this.#parentStore = parentStore;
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
   *
   * @remarks Throws if the service is not defined. Preserves whether
   * the overridden service is transient.
   */
  override<TName extends keyof TServices>(
    name: TName,
    value: (services: Store<TServices>) => TServices[TName],
  ): StoreDefinition<TServices> {
    const existing = this.#factories.get(name) ??
      (this.#parentStore != null
        ? getFactoryEntryFromStore(this.#parentStore, name)
        : undefined);
    if (existing == null) {
      throw new Error(`Service not defined: ${String(name)}`);
    }
    const factories = new Map(this.#factories);
    factories.set(name, { factory: value, transient: existing.transient });
    return new StoreDefinition<TServices>(factories, this.#parentStore);
  }

  /** Create the store. */
  finalize(): Store<TServices> {
    return new Store(this.#factories, this.#parentStore);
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
    return new StoreDefinition(factories, this.#parentStore) as any;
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
  return new StoreDefinition(EMPTY_MAP, undefined);
}

const EMPTY_MAP: ReadonlyMap<PropertyKey, never> = new Map<
  PropertyKey,
  never
>();

interface FactoryEntry {
  readonly factory: (store: Store<any>) => unknown;
  readonly transient: boolean;
}
