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
  #isSyncDisposing = false;
  #disposePromise?: Promise<void>;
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
   * Synchronously disposes all disposable services in the store
   * in reverse initialization order.
   *
   * @remarks This will error if any async disposable services (unless
   * they're also disposable) or pending async services are in the store.
   */
  [Symbol.dispose](): void {
    if (this.#disposePromise != null) {
      throw new Error(
        "Cannot synchronously dispose a store while async disposal is in progress.",
      );
    }
    if (this.#isSyncDisposing || this.#memoizedValues.size === 0) {
      return;
    }

    this.#isSyncDisposing = true;
    let errors: unknown[] | undefined;
    let hasAsyncDisposable = false;
    let hasPendingAsync = false;

    try {
      const entries = Array.from(this.#memoizedValues.entries());

      for (let i = entries.length - 1; i >= 0; i--) {
        const [key, rawValue] = entries[i];
        const current = this.#memoizedValues.get(key);
        if (
          !Object.is(current, rawValue) ||
          (current === undefined && !this.#memoizedValues.has(key))
        ) {
          continue;
        }

        let value: unknown;
        if (this.#resolvedAsyncValues?.has(key)) {
          value = this.#resolvedAsyncValues.get(key);
        } else if (rawValue instanceof Promise) {
          hasPendingAsync = true;
          continue;
        } else {
          value = rawValue;
        }

        if (isObjectOrFunction(value)) {
          let syncDispose: unknown;
          let asyncDispose: unknown;
          try {
            syncDispose = (value as any)[Symbol.dispose];
            if (typeof syncDispose !== "function") {
              asyncDispose = (value as any)[Symbol.asyncDispose];
            }
          } catch (err) {
            this.#deleteMemoized(key);
            (errors ??= []).push(err);
            continue;
          }

          if (typeof syncDispose === "function") {
            this.#deleteMemoized(key);
            try {
              syncDispose.call(value);
            } catch (err) {
              (errors ??= []).push(err);
            }
            continue;
          } else if (typeof asyncDispose === "function") {
            hasAsyncDisposable = true;
            continue;
          }
        }

        this.#deleteMemoized(key);
      }
    } finally {
      this.#isSyncDisposing = false;
    }

    if (hasAsyncDisposable) {
      (errors ??= []).push(
        new Error(
          "Cannot dispose a container containing async disposables. Use `await using` instead of `using`.",
        ),
      );
    }
    if (hasPendingAsync) {
      (errors ??= []).push(
        new Error(
          "Cannot dispose a container containing pending async services. Use `await using` instead of `using`.",
        ),
      );
    }

    if (errors != null) {
      throwDisposalErrors(errors);
    }
  }

  /**
   * Asynchronously disposes all disposable and async disposable services
   * in the store in reverse initialization order.
   */
  [Symbol.asyncDispose](): Promise<void> {
    if (this.#isSyncDisposing) {
      return Promise.reject(
        new Error(
          "Cannot asynchronously dispose a store while synchronous disposal is in progress.",
        ),
      );
    }
    if (this.#disposePromise != null) {
      return this.#disposePromise;
    }
    if (this.#memoizedValues.size === 0) {
      return RESOLVED_VOID;
    }
    let resolve!: () => void;
    let reject!: (err: unknown) => void;
    const promise = new Promise<void>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    this.#disposePromise = promise;
    this.#asyncDispose(promise).then(resolve, reject);
    return promise;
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
            if (this.#memoizedValues.size > 1) {
              // move to end so reverse disposal disposes dependents before dependencies
              this.#memoizedValues.delete(name);
              this.#memoizedValues.set(name, value);
            }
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

  async #asyncDispose(promise: Promise<void>): Promise<void> {
    try {
      // settle all in-flight async services (and dependencies they start) first
      // so completion order and resolved values are finalized before disposal
      while (true) {
        let pending: Promise<unknown>[] | undefined;
        for (const [key, rawValue] of this.#memoizedValues) {
          if (
            rawValue instanceof Promise &&
            !this.#resolvedAsyncValues?.has(key)
          ) {
            (pending ??= []).push(rawValue);
          }
        }
        if (pending == null) {
          break;
        }
        await Promise.allSettled(pending);
      }

      const entries = Array.from(this.#memoizedValues.entries());
      let errors: unknown[] | undefined;

      for (let i = entries.length - 1; i >= 0; i--) {
        const [key, rawValue] = entries[i];
        const current = this.#memoizedValues.get(key);
        if (
          !Object.is(current, rawValue) ||
          (current === undefined && !this.#memoizedValues.has(key))
        ) {
          continue;
        }

        const value = this.#resolvedAsyncValues?.has(key)
          ? this.#resolvedAsyncValues.get(key)
          : rawValue;
        this.#deleteMemoized(key);

        if (!isObjectOrFunction(value)) {
          continue;
        }

        try {
          // prefer async
          const asyncDispose = (value as any)[Symbol.asyncDispose];
          if (typeof asyncDispose === "function") {
            await asyncDispose.call(value);
          } else {
            const syncDispose = (value as any)[Symbol.dispose];
            if (typeof syncDispose === "function") {
              syncDispose.call(value);
            }
          }
        } catch (err) {
          (errors ??= []).push(err);
        }
      }

      if (errors != null) {
        throwDisposalErrors(errors);
      }
    } finally {
      if (this.#disposePromise === promise) {
        this.#disposePromise = undefined;
      }
    }
  }

  #deleteMemoized(key: PropertyKey) {
    this.#memoizedValues.delete(key);
    this.#resolvedAsyncValues?.delete(key);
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
const RESOLVED_VOID: Promise<void> = Promise.resolve();

interface FactoryEntry {
  readonly factory: (store: Store<any>) => unknown;
  readonly transient: boolean;
}

function isObjectOrFunction(value: unknown): value is object {
  return (typeof value === "object" && value !== null) ||
    typeof value === "function";
}

function throwDisposalErrors(errors: unknown[]) {
  if (errors.length === 1) {
    throw errors[0];
  } else if (errors.length > 1) {
    throw new AggregateError(errors, "Errors occurred while disposing store.");
  }
}
