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
    webhookSecret?: string;
    dashboardPassword?: string;
    issueActions: string[];
    bodyPreview: number;
    dataFile: string;
};
