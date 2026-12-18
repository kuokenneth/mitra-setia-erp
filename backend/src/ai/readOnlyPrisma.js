// A read-only view of the Prisma client for AI tools.
// Only read operations are reachable; every write, raw query and transaction
// throws before it reaches the database. Tools never receive the real client.
const READ_METHODS = new Set(["findMany", "findFirst", "findUnique", "findFirstOrThrow", "findUniqueOrThrow", "count", "aggregate", "groupBy"]);
const MAX_TAKE = 2000;

class ReadOnlyViolation extends Error {
  constructor(what) {
    super(`Mitra AI hanya dapat membaca data (operasi "${what}" diblokir)`);
    this.name = "ReadOnlyViolation";
  }
}

function guardArgs(method, args) {
  if (method !== "findMany" || !args) return args;
  // Cap unbounded list reads so an unusual question cannot pull a whole table.
  const take = args.take == null ? MAX_TAKE : Math.min(Math.abs(Number(args.take)) || MAX_TAKE, MAX_TAKE);
  return { ...args, take: args.take < 0 ? -take : take };
}

function readOnlyPrisma(prisma) {
  const models = new Map();
  return new Proxy({}, {
    get(_, prop) {
      if (typeof prop !== "string") return undefined;
      if (prop.startsWith("$")) throw new ReadOnlyViolation(prop);
      if (models.has(prop)) return models.get(prop);
      const delegate = prisma[prop];
      if (!delegate || typeof delegate !== "object") return undefined;
      const view = new Proxy({}, {
        get(__, method) {
          if (typeof method !== "string") return undefined;
          if (!READ_METHODS.has(method)) throw new ReadOnlyViolation(`${prop}.${method}`);
          return (args) => delegate[method](guardArgs(method, args));
        },
        set() { throw new ReadOnlyViolation(`${prop} (set)`); },
      });
      models.set(prop, view);
      return view;
    },
    set() { throw new ReadOnlyViolation("set"); },
  });
}

module.exports = { readOnlyPrisma, ReadOnlyViolation, READ_METHODS, MAX_TAKE };
