// Generated from the server's openapi.json by scripts/gen-api.ts. Don't edit it:
// after changing the route table, run "npm run gen:api -w @cromdb/admin-ui".
// A test fails while it differs from what the route table gives.

export interface Schemas {
  Error: {
    error: {
      code: string;
      message: string;
      details?: {
        [key: string]: unknown;
      };
    };
  };
  Health: {
    status: "ok";
  };
  Me: {
    personId: string;
    displayName: string | null;
    email: string;
    serverAdmin: boolean;
    serverName: string;
  };
  About: {
    serverName: string;
  };
  PersonCard: {
    personId: string;
    displayName: string | null;
  };
  PersonCards: {
    people: Schemas["PersonCard"][];
  };
  Person: {
    personId: string;
    email: string;
    displayName: string | null;
    status: "invited" | "active" | "disabled";
    statusAt: string;
    statusBy: string;
    serverAdmin: boolean;
    invitedBy: string;
    invitedAt: string;
    logins: Schemas["Login"][];
  };
  Login: {
    issuer: string;
    subject: string;
    addedAt: string;
  };
  PeoplePage: {
    people: Schemas["Person"][];
    next: string | null;
  };
  ServerAdminChange: {
    serverAdmin: boolean;
  };
  NewInvitation: {
    email: string;
    serverAdmin?: boolean;
  };
  Access: {
    visible: boolean;
    read: boolean;
    write: boolean;
    create: boolean;
    admin: boolean;
  };
  Database: {
    databaseId: string;
    name: string;
    createdAt: string;
    createdBy: string;
    access: Schemas["Access"];
    state: "ok" | "stale" | "backup" | "rewound" | "retired";
    home: null | Schemas["DatabaseHome"];
    syncPending: boolean;
    otherHolders: ({
      serverId: string;
      name: string;
    })[];
    newReplica: null | {
      from: string;
      fromName: string;
      requestedAt: string;
    };
    oldFile: null | Schemas["OldFile"];
  };
  UnavailableDatabase: {
    databaseId: string;
    name: string;
    reason: string;
  };
  DatabaseList: {
    databases: Schemas["Database"][];
    unavailable: Schemas["UnavailableDatabase"][];
  };
  NewDatabase: {
    name: string;
  };
  DatabaseSummary: {
    replicas: number;
    conflicts: number;
    conflictsCapped: boolean;
  };
  DatabaseSettings: {
    databaseId: string;
    name: string;
    purgeAfterDays: number;
    level: number;
    space?: {
      totalBytes: number;
      freeBytes: number;
    };
    compactedAt?: string;
  };
  DatabaseSettingsChange: {
    name: string;
    purgeAfterDays: number;
  };
  Replica: {
    instanceId: string;
    name?: string;
    createdAt: string;
    thisReplica: boolean;
    knownThrough?: number;
    status: "active" | "retired";
    introducedBy?: string;
    heldBy?: {
      serverId: string;
      name: string;
    };
  };
  ReplicaList: {
    replicas: Schemas["Replica"][];
    stale: boolean;
    staleSource?: string;
    purgedThrough: number;
  };
  AclLists: {
    admins: string[];
    creators: string[];
    writers: string[];
    readers: string[];
    noAccess: string[];
  };
  Acl: {
    admins: string[];
    creators: string[];
    writers: string[];
    readers: string[];
    noAccess: string[];
    version: string;
    createdAt: string;
    createdBy: string;
    updatedAt: string;
    updatedBy: string;
  };
  DocumentAccess: {
    read: boolean;
    update: boolean;
    delete: boolean;
  };
  Document: {
    id: string;
    parentId: string;
    version: string;
    deleted: boolean;
    content: {
      [key: string]: unknown;
    };
    fieldTypes: {
      [key: string]: "datetime";
    };
    readers: string[];
    writers: string[];
    createdAt: string;
    createdBy: string;
    updatedAt: string;
    updatedBy: string;
    updatedOn: string;
    inConflict: boolean;
    access: Schemas["DocumentAccess"];
  };
  NewDocument: {
    content: {
      [key: string]: unknown;
    };
    fieldTypes?: {
      [key: string]: "datetime";
    };
    readers?: string[];
    writers?: string[];
    parentId?: string;
  };
  DocumentChange: {
    content: {
      [key: string]: unknown;
    };
    fieldTypes?: {
      [key: string]: "datetime";
    };
    readers?: string[];
    writers?: string[];
  };
  SavedDocument: {
    document: Schemas["Document"];
    editedThroughConflict: boolean;
  };
  Written: {
    editedThroughConflict: boolean;
  };
  FindRequest: {
    filter?: {
      parentId?: string;
      topLevel?: boolean;
      orphaned?: boolean;
      inConflict?: boolean;
      where?: {
        [key: string]: string | number | boolean | null;
      };
      whereTypes?: {
        [key: string]: "datetime";
      };
    };
    limit?: number;
    after?: string;
  };
  DocumentPage: {
    documents: Schemas["Document"][];
    next: string | null;
  };
  ConflictVersion: {
    document: Schemas["Document"];
    isPrimary: boolean;
    authorized: boolean;
    deleted: boolean;
  };
  Conflict: {
    primaryId: string;
    version: string;
    versions: Schemas["ConflictVersion"][];
  };
  Resolution: {
    chooseId: string;
  } | {
    content: {
      [key: string]: unknown;
    };
    fieldTypes?: {
      [key: string]: "datetime";
    };
    readers?: string[];
    writers?: string[];
  } | {
    delete: true;
  };
  ServerSettings: {
    serverName: string;
    publicUrl: string;
    listen: string;
    tls: null | {
      certFile: string;
      keyFile: string;
    };
    trustProxy: boolean;
    oidcIssuer: string;
    oidcClientId: string;
    sessionIdleMinutes: number;
    sessionMaxDays: number;
    serverDbPurgeAfterDays: number;
    maintenanceHour: number;
    maintenanceTimeZone: string | null;
    updateCheck: boolean;
    backupKeep: number;
    syncIntervalSeconds: number;
    allowedOrigins: string[];
  };
  ServerSettingsChange: {
    serverName: string;
    publicUrl: string;
    listen: string;
    tls: null | {
      certFile: string;
      keyFile: string;
    };
    trustProxy: boolean;
    oidcIssuer: string;
    oidcClientId: string;
    sessionIdleMinutes: number;
    sessionMaxDays: number;
    serverDbPurgeAfterDays: number;
    maintenanceHour: number;
    maintenanceTimeZone: string | null;
    updateCheck: boolean;
    backupKeep: number;
    syncIntervalSeconds: number;
    allowedOrigins?: string[];
    allowPlainHttp?: boolean;
  };
  ServerSettingsView: {
    saved: Schemas["ServerSettings"];
    running: Schemas["ServerSettings"];
    allowedOriginWarnings: ({
      origin: string;
      reason: "otherSite" | "plainHttp";
      message: string;
    })[];
    restartKeys: string[];
    clientSecretSet: boolean;
    clientSecretWaiting: boolean;
    listenFixed: string | null;
    certificate: null | {
      validUntil: string | null;
    };
    canRestart: boolean;
    serverTimeZone: string | null;
    lastMaintenance: null | {
      at: string;
      ok: boolean;
    };
  };
  ClientSecretChange: {
    secret: string;
  };
  Restarting: {
    restarting: true;
  };
  MaintenanceResult: {
    databaseId: string;
    what: string;
    at: string;
    ok: boolean;
    tombstones?: number;
    entries?: number;
    compactedAt?: string;
    error?: string;
    skipped?: string;
  };
  Space: {
    totalBytes: number;
    freeBytes: number;
  };
  DatabaseBackups: {
    backups: ({
      set: string;
      finishedAt: string;
      bytes: number;
      instanceId: string;
      ofThisReplica: boolean;
    })[];
    replaced: ({
      name: string;
      keptAt: string;
      bytes: number;
    })[];
    suspects: number;
    suspectsCapped: boolean;
    sameClock: number;
  };
  AccessDifference: {
    why: "joined" | "synced";
    from: string;
    fromName?: string;
    at: string;
    lists: Schemas["AclLists"];
  };
  AccessDifferences: {
    differences: Schemas["AccessDifference"][];
  };
  RecoverRequest: {
    set: string;
  } | {
    replaced: string;
  };
  Recovered: {
    suspects: number;
    known: number;
    seen: number;
  };
  Suspect: {
    key: string;
    documentId: string;
    reason: "absent" | "concurrent" | "deleted";
    from: string;
    fromName?: string;
    recoveredAt: string;
    document: Schemas["Document"];
    current: string | null;
    currentDocument?: Schemas["Document"];
    sameClock: boolean;
  };
  SuspectPage: {
    suspects: Schemas["Suspect"][];
    next: string | null;
  };
  SuspectAccept: {
    ifVersion?: string;
  };
  SuspectAcceptContent: {
    ifVersion?: string;
    content: {
      [key: string]: unknown;
    };
    fieldTypes?: {
      [key: string]: "datetime";
    };
    readers?: string[];
    writers?: string[];
  };
  Adopted: {
    instanceId: string;
    retired: string;
  };
  BackupSet: {
    name: string;
    trigger: "scheduled" | "manual" | "command";
    startedAt: string;
    finishedAt: string;
    bytes: number;
    databases: number;
    skipped: ({
      databaseId: string;
      name: string;
      reason: string;
    })[];
  };
  BackupRun: {
    at: string;
    ok: boolean;
    trigger: "scheduled" | "manual" | "command";
    name?: string;
    bytes?: number;
    skipped?: number;
    error?: string;
  };
  BackupStart: {
    running: true;
    trigger: "scheduled" | "manual" | "command";
    startedAt: string;
    name: string;
  };
  BackupSetDetail: {
    name: string;
    trigger: "scheduled" | "manual" | "command";
    startedAt: string;
    finishedAt: string;
    bytes: number;
    databases: number;
    skipped: ({
      databaseId: string;
      name: string;
      reason: string;
    })[];
    contents: ({
      databaseId: string;
      name: string;
      bytes: number;
      onServer: boolean;
      otherHolders: ({
        serverId: string;
        name: string;
      })[];
    })[];
  };
  DatabaseRestoreRequest: {
    databaseId: string;
  };
  DatabaseRestored: {
    databaseId: string;
    name: string;
    instanceId: string;
    retired: string;
    replaced: string | null;
    registered: boolean;
  };
  SkippedDatabase: {
    databaseId: string;
    name: string;
    cause: "read-only" | "unavailable" | "other";
    state: "backup" | "rewound" | "retired" | null;
    reason: string;
    kept: number;
    sets: string[];
  };
  BackupList: {
    enabled: boolean;
    folder: string | null;
    keep: number;
    running: boolean;
    current: null | Schemas["BackupStart"];
    last: null | Schemas["BackupRun"];
    space: null | Schemas["Space"];
    sets: Schemas["BackupSet"][];
    skippedDatabases: Schemas["SkippedDatabase"][];
  };
  OldFile: {
    noticedAt: string;
    found: "data" | "backups";
    fileChangeAt: string | null;
    lastKnownAt: string;
    newReplicaAt: string | null;
    replaced: string | null;
  };
  ServerStatus: {
    serverName: string;
    publicUrl: string;
    versions: {
      server: string;
      driver: string;
      engine: string;
    };
    startedAt: string;
    databases: {
      available: number;
      unavailable: ({
        databaseId: string;
        name: string;
        reason: string;
        since: string;
      })[];
      oldFiles: ({
        databaseId: string;
        name: string;
        oldFile: Schemas["OldFile"];
        shared: boolean;
      })[];
      rewound: ({
        databaseId: string;
        name: string;
      })[];
      directoryWentBack: boolean;
    };
    bookmarks: {
      dataProblem: string | null;
      inBackups: boolean;
      backupsProblem: string | null;
      unchecked: ({
        databaseId: string;
        name: string;
      })[];
    };
    maintenance: {
      lastRunAt: string | null;
      nextDueAt: string;
      hour: number;
      zone: string;
      databases: Schemas["MaintenanceResult"][];
    };
    backups: {
      enabled: boolean;
      last: null | Schemas["BackupRun"];
      space: null | Schemas["Space"];
      skippedDatabases: Schemas["SkippedDatabase"][];
    };
    dataSpace: null | Schemas["Space"];
    update: {
      state: "off" | "pending" | "current" | "available" | "failed";
      checkedAt: string | null;
      latest: string | null;
      changesUrl: string | null;
    };
  };
  PeerInfo: {
    serverId: string;
    serverName: string;
    publicUrl: string;
    fingerprint: string;
    version: string;
    levels: {
      min: number;
      max: number;
    };
    issuer: string;
    clientId: string;
  };
  JoinRequestBody: {
    payload: {
      serverId: string;
      name: string;
      publicUrl: string;
      publicKey: string;
      version: string;
      levels: {
        min: number;
        max: number;
      };
      issuer: string;
      at: string;
      nonce: string;
    };
    signature: string;
  };
  JoinAccepted: {
    requestId: string;
    expiresAt: string;
    serverId: string;
    name: string;
    publicUrl: string;
    fingerprint: string;
  };
  JoinStatusRequest: {
    payload: {
      requestId: string;
      serverId: string;
      at: string;
      nonce: string;
    };
    signature: string;
  };
  Approval: {
    deploymentId: string;
    directoryDatabaseId: string;
    ticket: {
      [key: string]: unknown;
    };
    linkId: string;
    token: string;
    peer: {
      serverId: string;
      name: string;
      publicUrl: string;
      publicKey: string;
    };
  };
  JoinStatus: {
    state: "pending" | "approved" | "refused";
    reason?: string;
    approval?: Schemas["Approval"];
  };
  TokenRequest: {
    payload: {
      serverId: string;
      peer: string;
      at: string;
      nonce: string;
    };
    signature: string;
  };
  LinkToken: {
    linkId: string;
    token: string;
  };
  PeerStatus: {
    serverId: string;
    deploymentId: string;
    version: string;
    levels: {
      min: number;
      max: number;
    };
  };
  SyncHello: {
    hello: {
      [key: string]: unknown;
    };
  };
  ExportRequest: {
    since: number;
    limit: number;
  };
  SyncBatch: {
    batch: {
      [key: string]: unknown;
    };
  };
  PositionRequest: {
    sourceInstanceId: string;
  };
  SyncPosition: {
    since: number;
  };
  SyncApplied: {
    applied: number;
    skipped: number;
    toSeq: number;
    hasMore: boolean;
  };
  LinkSync: {
    lastAttemptAt: string | null;
    lastSuccessAt: string | null;
    reachable: boolean | null;
    since: string | null;
    error: null | {
      failure: string;
      code: string | null;
      message: string;
    };
    received: number;
    sent: number;
    running: boolean;
    databases: ({
      databaseId: string;
      name: string;
      error: null | {
        failure: string;
        code: string | null;
        message: string;
      };
      received: number;
      sent: number;
    })[];
    failures: number;
    nextAt: string | null;
  };
  ServerLink: {
    linkId: string;
    runner: string;
    peer: string;
    status: "active" | "revoked";
    createdAt: string;
    runHere: boolean;
    plainHttp: boolean;
    sync: null | Schemas["LinkSync"];
    served: null | {
      lastAt: string;
      received: number;
    };
  };
  ServerEntry: {
    serverId: string;
    name: string;
    publicUrl: string;
    fingerprint: string;
    version: string;
    versionDiffers: boolean;
    joinedAt: string;
    approvedBy: string;
    removed: null | {
      at: string;
      by: string;
      on: string;
    };
    self: boolean;
    directoryHome: boolean;
    links: Schemas["ServerLink"][];
    daysLeft: null | {
      days: number;
      databaseId: string;
      name: string;
    };
  };
  PendingJoin: {
    requestId: string;
    serverId: string;
    name: string;
    publicUrl: string;
    address: string;
    version: string;
    versionDiffers: boolean;
    fingerprint: string;
    receivedAt: string;
    expiresAt: string;
  };
  DirectoryHome: {
    home: string;
    generation: number;
    kind: "start" | "move" | "takeover" | "confirm";
    at: string;
    state: "home" | "pending" | "elsewhere" | "lost";
    waitingFor: string[];
    homeRemoved: boolean;
  };
  ServersView: {
    serverId: string;
    fingerprint: string;
    removed: boolean;
    directoryHome: null | Schemas["DirectoryHome"];
    servers: Schemas["ServerEntry"][];
    joinRequests: Schemas["PendingJoin"][];
    syncIntervalSeconds: number;
    writesHeld: ({
      databaseId: string;
      name: string;
      directory: boolean;
      holders: string[];
    })[];
  };
  LinkRequest: {
    address?: string;
  };
  ServerRemoved: {
    server: Schemas["ServerEntry"];
    directoryHome: boolean;
    databases: ({
      databaseId: string;
      name: string;
      heldHere: boolean;
      holders: string[];
    })[];
  };
  CatalogEntry: {
    databaseId: string;
    name: string;
    createdAt: string;
    createdBy: string;
    here: boolean;
    home: Schemas["DatabaseHome"];
    holders: ({
      serverId: string;
      name: string;
      publicUrl: string;
      instanceId: string;
    })[];
  };
  CatalogList: {
    databases: Schemas["CatalogEntry"][];
  };
  AddDatabase: {
    serverId: string;
  };
  DatabaseAdded: {
    delivery: "delivered" | "collect";
  };
  TicketDelivery: {
    databaseId: string;
    ticket: {
      [key: string]: unknown;
    };
    replaces?: string;
    hello?: {
      [key: string]: unknown;
    };
  };
  TicketRequest: {
    databaseId: string;
    replaces?: string;
    anyway?: boolean;
  };
  TicketAnswer: {
    ticket: {
      [key: string]: unknown;
    };
    hello?: {
      [key: string]: unknown;
    };
  };
  TicketList: {
    tickets: ({
      databaseId: string;
      ticket: {
        [key: string]: unknown;
      };
    })[];
    wanted: ({
      databaseId: string;
      replaces: string;
      hello: boolean;
    })[];
  };
  TicketReceived: {
    databaseId: string;
  };
  NewReplicaMade: {
    from: string;
    fromName: string;
    delivery: "now" | "waiting";
    joined: boolean;
    replaced: string | null;
  };
  DatabaseHome: {
    serverId: string;
    name: string;
    publicUrl: string | null;
    here: boolean;
    state: "home" | "pending" | "elsewhere" | "lost";
    kind: "start" | "move" | "takeover" | "confirm";
    generation: number;
    removed: boolean;
    waitingFor: string[];
  };
  HomeMove: {
    serverId: string;
  };
  Joining: {
    state: "asking" | "waiting" | "refused" | "approved";
    since: string;
    server: {
      name: string;
      publicUrl: string;
      fingerprint: string;
    };
    joining: {
      address: string;
      serverId: string | null;
      name: string | null;
      publicUrl: string | null;
      fingerprint: string | null;
    };
    reason: string | null;
    lastError: string | null;
  };
}

/** Each API operation's method and path. */
export const OPERATIONS = {
  health: { method: "GET", path: "/api/v0/health", ifMatch: false },
  openapi: { method: "GET", path: "/api/v0/openapi.json", ifMatch: false },
  about: { method: "GET", path: "/api/v0/server/about", ifMatch: false },
  me: { method: "GET", path: "/api/v0/me", ifMatch: false },
  listPeople: { method: "GET", path: "/api/v0/people", ifMatch: false },
  getPersonCards: { method: "GET", path: "/api/v0/people/cards", ifMatch: false },
  getPersonCard: { method: "GET", path: "/api/v0/people/{personId}", ifMatch: false },
  getPerson: { method: "GET", path: "/api/v0/people/{personId}/details", ifMatch: false },
  disablePerson: { method: "POST", path: "/api/v0/people/{personId}/disable", ifMatch: true },
  enablePerson: { method: "POST", path: "/api/v0/people/{personId}/enable", ifMatch: true },
  setServerAdmin: { method: "PUT", path: "/api/v0/people/{personId}/server-admin", ifMatch: true },
  listInvitations: { method: "GET", path: "/api/v0/invitations", ifMatch: false },
  invite: { method: "POST", path: "/api/v0/invitations", ifMatch: false },
  revokeInvitation: { method: "DELETE", path: "/api/v0/invitations/{personId}", ifMatch: true },
  getServerSettings: { method: "GET", path: "/api/v0/server/settings", ifMatch: false },
  saveServerSettings: { method: "PUT", path: "/api/v0/server/settings", ifMatch: true },
  setClientSecret: { method: "PUT", path: "/api/v0/server/client-secret", ifMatch: false },
  restartServer: { method: "POST", path: "/api/v0/server/restart", ifMatch: false },
  listBackups: { method: "GET", path: "/api/v0/server/backups", ifMatch: false },
  backUpNow: { method: "POST", path: "/api/v0/server/backups", ifMatch: false },
  getBackup: { method: "GET", path: "/api/v0/server/backups/{name}", ifMatch: false },
  restoreDatabase: { method: "POST", path: "/api/v0/server/backups/{name}/restore", ifMatch: false },
  getServerStatus: { method: "GET", path: "/api/v0/server/status", ifMatch: false },
  getJoining: { method: "GET", path: "/api/v0/server/joining", ifMatch: false },
  listServers: { method: "GET", path: "/api/v0/server/servers", ifMatch: false },
  takeWrites: { method: "POST", path: "/api/v0/server/writes/take", ifMatch: false },
  approveJoin: { method: "POST", path: "/api/v0/server/join-requests/{requestId}/approve", ifMatch: false },
  refuseJoin: { method: "POST", path: "/api/v0/server/join-requests/{requestId}/refuse", ifMatch: false },
  syncNow: { method: "POST", path: "/api/v0/server/servers/{serverId}/sync", ifMatch: false },
  linkServer: { method: "POST", path: "/api/v0/server/servers/{serverId}/link", ifMatch: false },
  revokeLink: { method: "POST", path: "/api/v0/server/links/{linkId}/revoke", ifMatch: false },
  removeServer: { method: "POST", path: "/api/v0/server/servers/{serverId}/remove", ifMatch: false },
  moveDirectoryHome: { method: "POST", path: "/api/v0/server/directory-home/move", ifMatch: false },
  takeOverDirectoryHome: { method: "POST", path: "/api/v0/server/directory-home/take-over", ifMatch: false },
  confirmDirectoryHome: { method: "POST", path: "/api/v0/server/directory-home/confirm", ifMatch: false },
  listCatalog: { method: "GET", path: "/api/v0/server/databases", ifMatch: false },
  addDatabaseToServer: { method: "POST", path: "/api/v0/server/databases/{catalogId}/add", ifMatch: false },
  addDatabaseHere: { method: "POST", path: "/api/v0/server/databases/{catalogId}/add-here", ifMatch: false },
  getNewReplica: { method: "POST", path: "/api/v0/server/databases/{catalogId}/new-replica", ifMatch: false },
  removeDatabaseFromServer: { method: "POST", path: "/api/v0/server/databases/{catalogId}/remove", ifMatch: false },
  moveDatabaseHome: { method: "POST", path: "/api/v0/server/databases/{catalogId}/home/move", ifMatch: false },
  takeOverDatabaseHome: { method: "POST", path: "/api/v0/server/databases/{catalogId}/home/take-over", ifMatch: false },
  confirmDatabaseHome: { method: "POST", path: "/api/v0/server/databases/{catalogId}/home/confirm", ifMatch: false },
  listDatabases: { method: "GET", path: "/api/v0/databases", ifMatch: false },
  createDatabase: { method: "POST", path: "/api/v0/databases", ifMatch: false },
  getDatabase: { method: "GET", path: "/api/v0/databases/{databaseId}", ifMatch: false },
  getDatabaseSummary: { method: "GET", path: "/api/v0/databases/{databaseId}/summary", ifMatch: false },
  getDatabaseSettings: { method: "GET", path: "/api/v0/databases/{databaseId}/settings", ifMatch: false },
  saveDatabaseSettings: { method: "PUT", path: "/api/v0/databases/{databaseId}/settings", ifMatch: true },
  listReplicas: { method: "GET", path: "/api/v0/databases/{databaseId}/replicas", ifMatch: false },
  retireReplica: { method: "POST", path: "/api/v0/databases/{databaseId}/replicas/{instanceId}/retire", ifMatch: false },
  getAcl: { method: "GET", path: "/api/v0/databases/{databaseId}/acl", ifMatch: false },
  saveAcl: { method: "PUT", path: "/api/v0/databases/{databaseId}/acl", ifMatch: true },
  createDocument: { method: "POST", path: "/api/v0/databases/{databaseId}/documents", ifMatch: false },
  getDocument: { method: "GET", path: "/api/v0/databases/{databaseId}/documents/{documentId}", ifMatch: false },
  saveDocument: { method: "PUT", path: "/api/v0/databases/{databaseId}/documents/{documentId}", ifMatch: true },
  deleteDocument: { method: "DELETE", path: "/api/v0/databases/{databaseId}/documents/{documentId}", ifMatch: true },
  findDocuments: { method: "POST", path: "/api/v0/databases/{databaseId}/find", ifMatch: false },
  getConflict: { method: "GET", path: "/api/v0/databases/{databaseId}/documents/{documentId}/conflict", ifMatch: false },
  resolveConflict: { method: "POST", path: "/api/v0/databases/{databaseId}/documents/{documentId}/conflict/resolve", ifMatch: true },
  getDatabaseBackups: { method: "GET", path: "/api/v0/databases/{databaseId}/backups", ifMatch: false },
  recoverDatabase: { method: "POST", path: "/api/v0/databases/{databaseId}/recover", ifMatch: false },
  listSuspects: { method: "GET", path: "/api/v0/databases/{databaseId}/suspects", ifMatch: false },
  acceptSuspect: { method: "POST", path: "/api/v0/databases/{databaseId}/suspects/{key}/accept", ifMatch: false },
  acceptSuspectWithContent: { method: "POST", path: "/api/v0/databases/{databaseId}/suspects/{key}/accept-content", ifMatch: false },
  discardSuspect: { method: "POST", path: "/api/v0/databases/{databaseId}/suspects/{key}/discard", ifMatch: false },
  listAccessDifferences: { method: "GET", path: "/api/v0/databases/{databaseId}/access-differences", ifMatch: false },
  dismissAccessDifferences: { method: "POST", path: "/api/v0/databases/{databaseId}/access-differences/dismiss", ifMatch: false },
  oldFileDone: { method: "POST", path: "/api/v0/databases/{databaseId}/old-file/done", ifMatch: false },
  adoptDatabase: { method: "POST", path: "/api/v0/databases/{databaseId}/adopt", ifMatch: false },
  peerInfo: { method: "GET", path: "/api/v0/peer/info", ifMatch: false },
  peerJoin: { method: "POST", path: "/api/v0/peer/join", ifMatch: false },
  peerJoinStatus: { method: "POST", path: "/api/v0/peer/join/status", ifMatch: false },
  peerToken: { method: "POST", path: "/api/v0/peer/token", ifMatch: false },
  peerRotateToken: { method: "POST", path: "/api/v0/peer/token/rotate", ifMatch: false },
  peerStatus: { method: "GET", path: "/api/v0/peer/status", ifMatch: false },
  peerHello: { method: "POST", path: "/api/v0/peer/sync/{databaseId}/hello", ifMatch: false },
  peerExport: { method: "POST", path: "/api/v0/peer/sync/{databaseId}/export", ifMatch: false },
  peerPosition: { method: "POST", path: "/api/v0/peer/sync/{databaseId}/position", ifMatch: false },
  peerApply: { method: "POST", path: "/api/v0/peer/sync/{databaseId}/apply", ifMatch: false },
  peerDeliverTicket: { method: "POST", path: "/api/v0/peer/tickets/deliver", ifMatch: false },
  peerTickets: { method: "GET", path: "/api/v0/peer/tickets", ifMatch: false },
  peerRequestTicket: { method: "POST", path: "/api/v0/peer/tickets/request", ifMatch: false },
} as const;

export interface Operations {
  health: {
    params: Record<string, never>;
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["Health"];
      500: Schemas["Error"];
    };
  };
  openapi: {
    params: Record<string, never>;
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      200: {
        [key: string]: unknown;
      };
      500: Schemas["Error"];
    };
  };
  about: {
    params: Record<string, never>;
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["About"];
      500: Schemas["Error"];
    };
  };
  me: {
    params: Record<string, never>;
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["Me"];
      401: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  listPeople: {
    params: Record<string, never>;
    query: {
      q?: string;
      status?: "invited" | "active" | "disabled";
      limit?: number;
      after?: string;
    };
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["PeoplePage"];
      400: Schemas["Error"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  getPersonCards: {
    params: Record<string, never>;
    query: {
      ids?: string;
    };
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["PersonCards"];
      400: Schemas["Error"];
      401: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  getPersonCard: {
    params: { personId: string; };
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["PersonCard"];
      401: Schemas["Error"];
      404: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  getPerson: {
    params: { personId: string; };
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["Person"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      404: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  disablePerson: {
    params: { personId: string; };
    query: Record<string, never>;
    body: undefined;
    ifMatch: true;
    responses: {
      200: Schemas["Person"];
      400: Schemas["Error"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      404: Schemas["Error"];
      409: Schemas["Error"];
      412: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      428: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  enablePerson: {
    params: { personId: string; };
    query: Record<string, never>;
    body: undefined;
    ifMatch: true;
    responses: {
      200: Schemas["Person"];
      400: Schemas["Error"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      404: Schemas["Error"];
      412: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      428: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  setServerAdmin: {
    params: { personId: string; };
    query: Record<string, never>;
    body: Schemas["ServerAdminChange"];
    ifMatch: true;
    responses: {
      200: Schemas["Person"];
      400: Schemas["Error"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      404: Schemas["Error"];
      409: Schemas["Error"];
      412: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      428: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  listInvitations: {
    params: Record<string, never>;
    query: {
      q?: string;
      limit?: number;
      after?: string;
    };
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["PeoplePage"];
      400: Schemas["Error"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  invite: {
    params: Record<string, never>;
    query: Record<string, never>;
    body: Schemas["NewInvitation"];
    ifMatch: false;
    responses: {
      201: Schemas["Person"];
      400: Schemas["Error"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      409: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  revokeInvitation: {
    params: { personId: string; };
    query: Record<string, never>;
    body: undefined;
    ifMatch: true;
    responses: {
      200: Schemas["Person"];
      400: Schemas["Error"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      404: Schemas["Error"];
      409: Schemas["Error"];
      412: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      428: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  getServerSettings: {
    params: Record<string, never>;
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["ServerSettingsView"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  saveServerSettings: {
    params: Record<string, never>;
    query: Record<string, never>;
    body: Schemas["ServerSettingsChange"];
    ifMatch: true;
    responses: {
      200: Schemas["ServerSettingsView"];
      400: Schemas["Error"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      412: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      428: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  setClientSecret: {
    params: Record<string, never>;
    query: Record<string, never>;
    body: Schemas["ClientSecretChange"];
    ifMatch: false;
    responses: {
      204: undefined;
      400: Schemas["Error"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  restartServer: {
    params: Record<string, never>;
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      202: Schemas["Restarting"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      409: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  listBackups: {
    params: Record<string, never>;
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["BackupList"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  backUpNow: {
    params: Record<string, never>;
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      202: Schemas["BackupStart"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      409: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
      507: Schemas["Error"];
    };
  };
  getBackup: {
    params: { name: string; };
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["BackupSetDetail"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      404: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  restoreDatabase: {
    params: { name: string; };
    query: Record<string, never>;
    body: Schemas["DatabaseRestoreRequest"];
    ifMatch: false;
    responses: {
      200: Schemas["DatabaseRestored"];
      400: Schemas["Error"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      404: Schemas["Error"];
      409: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  getServerStatus: {
    params: Record<string, never>;
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["ServerStatus"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  getJoining: {
    params: Record<string, never>;
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["Joining"];
      404: Schemas["Error"];
      500: Schemas["Error"];
    };
  };
  listServers: {
    params: Record<string, never>;
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["ServersView"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  takeWrites: {
    params: Record<string, never>;
    query: Record<string, never>;
    body: {
      databaseId?: string;
    };
    ifMatch: false;
    responses: {
      200: {
        released: ({
          databaseId: string;
          name: string;
          directory: boolean;
          holders: string[];
        })[];
      };
      400: Schemas["Error"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      404: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  approveJoin: {
    params: { requestId: string; };
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["ServersView"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      404: Schemas["Error"];
      409: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  refuseJoin: {
    params: { requestId: string; };
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["ServersView"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      404: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  syncNow: {
    params: { serverId: string; };
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["LinkSync"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      409: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  linkServer: {
    params: { serverId: string; };
    query: Record<string, never>;
    body: Schemas["LinkRequest"];
    ifMatch: false;
    responses: {
      200: Schemas["LinkSync"];
      400: Schemas["Error"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      404: Schemas["Error"];
      409: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      500: Schemas["Error"];
      502: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  revokeLink: {
    params: { linkId: string; };
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["ServersView"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      404: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  removeServer: {
    params: { serverId: string; };
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["ServerRemoved"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      404: Schemas["Error"];
      409: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  moveDirectoryHome: {
    params: Record<string, never>;
    query: Record<string, never>;
    body: Schemas["HomeMove"];
    ifMatch: false;
    responses: {
      200: Schemas["ServersView"];
      400: Schemas["Error"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      404: Schemas["Error"];
      409: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  takeOverDirectoryHome: {
    params: Record<string, never>;
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["ServersView"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      409: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  confirmDirectoryHome: {
    params: Record<string, never>;
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["ServersView"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      409: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  listCatalog: {
    params: Record<string, never>;
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["CatalogList"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  addDatabaseToServer: {
    params: { catalogId: string; };
    query: Record<string, never>;
    body: Schemas["AddDatabase"];
    ifMatch: false;
    responses: {
      200: Schemas["DatabaseAdded"];
      400: Schemas["Error"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      404: Schemas["Error"];
      409: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      500: Schemas["Error"];
      502: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  addDatabaseHere: {
    params: { catalogId: string; };
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["CatalogEntry"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      404: Schemas["Error"];
      409: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      500: Schemas["Error"];
      502: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  getNewReplica: {
    params: { catalogId: string; };
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["NewReplicaMade"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      404: Schemas["Error"];
      409: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      500: Schemas["Error"];
      502: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  removeDatabaseFromServer: {
    params: { catalogId: string; };
    query: Record<string, never>;
    body: Schemas["AddDatabase"];
    ifMatch: false;
    responses: {
      200: Schemas["CatalogEntry"];
      400: Schemas["Error"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      404: Schemas["Error"];
      409: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  moveDatabaseHome: {
    params: { catalogId: string; };
    query: Record<string, never>;
    body: Schemas["HomeMove"];
    ifMatch: false;
    responses: {
      200: Schemas["CatalogEntry"];
      400: Schemas["Error"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      404: Schemas["Error"];
      409: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  takeOverDatabaseHome: {
    params: { catalogId: string; };
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["CatalogEntry"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      404: Schemas["Error"];
      409: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  confirmDatabaseHome: {
    params: { catalogId: string; };
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["CatalogEntry"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      404: Schemas["Error"];
      409: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  listDatabases: {
    params: Record<string, never>;
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["DatabaseList"];
      401: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  createDatabase: {
    params: Record<string, never>;
    query: Record<string, never>;
    body: Schemas["NewDatabase"];
    ifMatch: false;
    responses: {
      201: Schemas["Database"];
      400: Schemas["Error"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  getDatabase: {
    params: { databaseId: string; };
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["Database"];
      401: Schemas["Error"];
      404: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  getDatabaseSummary: {
    params: { databaseId: string; };
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["DatabaseSummary"];
      401: Schemas["Error"];
      404: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  getDatabaseSettings: {
    params: { databaseId: string; };
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["DatabaseSettings"];
      401: Schemas["Error"];
      404: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  saveDatabaseSettings: {
    params: { databaseId: string; };
    query: Record<string, never>;
    body: Schemas["DatabaseSettingsChange"];
    ifMatch: true;
    responses: {
      200: Schemas["DatabaseSettings"];
      400: Schemas["Error"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      404: Schemas["Error"];
      409: Schemas["Error"];
      412: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      428: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  listReplicas: {
    params: { databaseId: string; };
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["ReplicaList"];
      401: Schemas["Error"];
      404: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  retireReplica: {
    params: { databaseId: string; instanceId: string; };
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      204: undefined;
      401: Schemas["Error"];
      403: Schemas["Error"];
      404: Schemas["Error"];
      409: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  getAcl: {
    params: { databaseId: string; };
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["Acl"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      404: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  saveAcl: {
    params: { databaseId: string; };
    query: Record<string, never>;
    body: Schemas["AclLists"];
    ifMatch: true;
    responses: {
      200: Schemas["Acl"];
      400: Schemas["Error"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      404: Schemas["Error"];
      409: Schemas["Error"];
      412: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      428: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  createDocument: {
    params: { databaseId: string; };
    query: Record<string, never>;
    body: Schemas["NewDocument"];
    ifMatch: false;
    responses: {
      201: Schemas["Document"];
      400: Schemas["Error"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      404: Schemas["Error"];
      409: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  getDocument: {
    params: { databaseId: string; documentId: string; };
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["Document"];
      401: Schemas["Error"];
      404: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  saveDocument: {
    params: { databaseId: string; documentId: string; };
    query: Record<string, never>;
    body: Schemas["DocumentChange"];
    ifMatch: true;
    responses: {
      200: Schemas["SavedDocument"];
      400: Schemas["Error"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      404: Schemas["Error"];
      409: Schemas["Error"];
      412: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      428: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  deleteDocument: {
    params: { databaseId: string; documentId: string; };
    query: Record<string, never>;
    body: undefined;
    ifMatch: true;
    responses: {
      200: Schemas["Written"];
      400: Schemas["Error"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      404: Schemas["Error"];
      409: Schemas["Error"];
      412: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      428: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  findDocuments: {
    params: { databaseId: string; };
    query: Record<string, never>;
    body: Schemas["FindRequest"];
    ifMatch: false;
    responses: {
      200: Schemas["DocumentPage"];
      400: Schemas["Error"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      404: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  getConflict: {
    params: { databaseId: string; documentId: string; };
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["Conflict"];
      401: Schemas["Error"];
      404: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  resolveConflict: {
    params: { databaseId: string; documentId: string; };
    query: Record<string, never>;
    body: Schemas["Resolution"];
    ifMatch: true;
    responses: {
      200: Schemas["Written"];
      400: Schemas["Error"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      404: Schemas["Error"];
      409: Schemas["Error"];
      412: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      428: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  getDatabaseBackups: {
    params: { databaseId: string; };
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["DatabaseBackups"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      404: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  recoverDatabase: {
    params: { databaseId: string; };
    query: Record<string, never>;
    body: Schemas["RecoverRequest"];
    ifMatch: false;
    responses: {
      200: Schemas["Recovered"];
      400: Schemas["Error"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      404: Schemas["Error"];
      409: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  listSuspects: {
    params: { databaseId: string; };
    query: {
      limit?: number;
      after?: string;
    };
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["SuspectPage"];
      400: Schemas["Error"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      404: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  acceptSuspect: {
    params: { databaseId: string; key: string; };
    query: Record<string, never>;
    body: Schemas["SuspectAccept"];
    ifMatch: false;
    responses: {
      200: Schemas["Written"];
      400: Schemas["Error"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      404: Schemas["Error"];
      409: Schemas["Error"];
      412: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  acceptSuspectWithContent: {
    params: { databaseId: string; key: string; };
    query: Record<string, never>;
    body: Schemas["SuspectAcceptContent"];
    ifMatch: false;
    responses: {
      200: Schemas["Written"];
      400: Schemas["Error"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      404: Schemas["Error"];
      409: Schemas["Error"];
      412: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  discardSuspect: {
    params: { databaseId: string; key: string; };
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      204: undefined;
      401: Schemas["Error"];
      403: Schemas["Error"];
      404: Schemas["Error"];
      409: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  listAccessDifferences: {
    params: { databaseId: string; };
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["AccessDifferences"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      404: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  dismissAccessDifferences: {
    params: { databaseId: string; };
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      204: undefined;
      401: Schemas["Error"];
      403: Schemas["Error"];
      404: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  oldFileDone: {
    params: { databaseId: string; };
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      204: undefined;
      401: Schemas["Error"];
      403: Schemas["Error"];
      404: Schemas["Error"];
      409: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  adoptDatabase: {
    params: { databaseId: string; };
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["Adopted"];
      401: Schemas["Error"];
      403: Schemas["Error"];
      404: Schemas["Error"];
      409: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  peerInfo: {
    params: Record<string, never>;
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["PeerInfo"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  peerJoin: {
    params: Record<string, never>;
    query: Record<string, never>;
    body: Schemas["JoinRequestBody"];
    ifMatch: false;
    responses: {
      202: Schemas["JoinAccepted"];
      400: Schemas["Error"];
      401: Schemas["Error"];
      409: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      429: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  peerJoinStatus: {
    params: Record<string, never>;
    query: Record<string, never>;
    body: Schemas["JoinStatusRequest"];
    ifMatch: false;
    responses: {
      200: Schemas["JoinStatus"];
      400: Schemas["Error"];
      401: Schemas["Error"];
      404: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  peerToken: {
    params: Record<string, never>;
    query: Record<string, never>;
    body: Schemas["TokenRequest"];
    ifMatch: false;
    responses: {
      200: Schemas["LinkToken"];
      400: Schemas["Error"];
      401: Schemas["Error"];
      409: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  peerRotateToken: {
    params: Record<string, never>;
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["LinkToken"];
      401: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      429: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  peerStatus: {
    params: Record<string, never>;
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["PeerStatus"];
      401: Schemas["Error"];
      429: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  peerHello: {
    params: { databaseId: string; };
    query: Record<string, never>;
    body: Schemas["SyncHello"];
    ifMatch: false;
    responses: {
      200: Schemas["SyncHello"];
      400: Schemas["Error"];
      401: Schemas["Error"];
      404: Schemas["Error"];
      409: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      429: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  peerExport: {
    params: { databaseId: string; };
    query: Record<string, never>;
    body: Schemas["ExportRequest"];
    ifMatch: false;
    responses: {
      200: Schemas["SyncBatch"];
      400: Schemas["Error"];
      401: Schemas["Error"];
      404: Schemas["Error"];
      409: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      429: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  peerPosition: {
    params: { databaseId: string; };
    query: Record<string, never>;
    body: Schemas["PositionRequest"];
    ifMatch: false;
    responses: {
      200: Schemas["SyncPosition"];
      400: Schemas["Error"];
      401: Schemas["Error"];
      404: Schemas["Error"];
      409: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      429: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  peerApply: {
    params: { databaseId: string; };
    query: Record<string, never>;
    body: Schemas["SyncBatch"];
    ifMatch: false;
    responses: {
      200: Schemas["SyncApplied"];
      400: Schemas["Error"];
      401: Schemas["Error"];
      404: Schemas["Error"];
      409: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      429: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  peerDeliverTicket: {
    params: Record<string, never>;
    query: Record<string, never>;
    body: Schemas["TicketDelivery"];
    ifMatch: false;
    responses: {
      200: Schemas["TicketReceived"];
      400: Schemas["Error"];
      401: Schemas["Error"];
      404: Schemas["Error"];
      409: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      429: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  peerTickets: {
    params: Record<string, never>;
    query: Record<string, never>;
    body: undefined;
    ifMatch: false;
    responses: {
      200: Schemas["TicketList"];
      401: Schemas["Error"];
      429: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
  peerRequestTicket: {
    params: Record<string, never>;
    query: Record<string, never>;
    body: Schemas["TicketRequest"];
    ifMatch: false;
    responses: {
      200: Schemas["TicketAnswer"];
      400: Schemas["Error"];
      401: Schemas["Error"];
      404: Schemas["Error"];
      409: Schemas["Error"];
      413: Schemas["Error"];
      415: Schemas["Error"];
      429: Schemas["Error"];
      500: Schemas["Error"];
      503: Schemas["Error"];
    };
  };
}
