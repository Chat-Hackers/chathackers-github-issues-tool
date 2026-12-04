export type MatrixEvent = {
    type: string;
    event_id: string;
    content: any;
    sender: string;
    origin_server_ts: number;
    room_id: string;
    displayname?: string;
    unsigned?: any;
};

export type Reply = { message: string; context?: object };

export type Config = {
    toolId: string;
    toolUrl: string;
    hubUrl?: string;
    toolSecret?: string;
    dashboardPassword?: string;
    issueActions: string[];
    bodyPreview: number;
    /** Comments starting with this are posted (new comments on issues only). Empty: comments are never posted. */
    commentPrefix: string;
    commentPreview: number;
    /** Show the second line (what happened, repo, author, labels). GITHUB_SHOW_DETAILS=false hides it. */
    showDetails?: boolean;
    dataFile: string;
};
