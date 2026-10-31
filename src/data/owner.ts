// Who new rows belong to (data-model §1.5): the signed-in account's id, or null for a guest.
// Set by the cloud sync hook from the session; every INSERT in src/data/ uses it.
let ownerId: string | null = null;

export function setOwner(userId: string | null) {
  ownerId = userId;
}

export function owner(): string | null {
  return ownerId;
}
