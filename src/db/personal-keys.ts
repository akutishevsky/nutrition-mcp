import { getSupabase, selectAllForUser } from "./client.js";

export interface KeyMetadata {
    id: string;
    name: string;
    last_four: string;
    scope: string;
    created_at: string;
    last_used_at: string | null;
    expires_at: string;
}
export type KeyExport = Omit<KeyMetadata, "last_four" | "id">;
export type KeyOwner = Pick<KeyMetadata, "id" | "expires_at" | "scope"> & {
    user_id: string;
};
const columns = "name,scope,created_at,last_used_at,expires_at";

export async function exportPersonalKeys(userId: string): Promise<KeyExport[]> {
    const rows = await selectAllForUser<Omit<KeyMetadata, "last_four">>(
        "personal_api_keys",
        "id," + columns,
        "personal keys",
        userId,
        ["created_at", "id"],
        "id",
    );
    return rows.map(({ id, ...row }) => row);
}

export const personalKeys = {
    list(userId: string) {
        return selectAllForUser<KeyMetadata>(
            "personal_api_keys",
            "id,last_four," + columns,
            "personal keys",
            userId,
            ["created_at", "id"],
            "id",
        );
    },
    async create(
        userId: string,
        name: string,
        hash: string,
        lastFour: string,
    ): Promise<KeyMetadata | null> {
        const { data, error } = await getSupabase().rpc(
            "create_personal_api_key",
            {
                p_user_id: userId,
                p_name: name,
                p_hash: hash,
                p_last_four: lastFour,
            },
        );
        if (error || !Array.isArray(data))
            throw new Error("Key creation failed");
        return data[0] ?? null;
    },
    async revoke(userId: string, id: string) {
        const { data, error } = await getSupabase()
            .from("personal_api_keys")
            .delete()
            .eq("user_id", userId)
            .eq("id", id)
            .select("id")
            .maybeSingle();
        if (error) throw new Error("Key revocation failed");
        return !!data;
    },
    async lookup(hash: string): Promise<KeyOwner | null> {
        const { data, error } = await getSupabase()
            .from("personal_api_keys")
            .select("id,user_id,expires_at,scope")
            .eq("token_hash", hash)
            .maybeSingle();
        if (error) throw new Error("Key lookup failed");
        return data;
    },
    async touch(key: KeyOwner): Promise<"ok" | "key_expired" | "invalid_key"> {
        const { data, error } = await getSupabase().rpc(
            "touch_personal_api_key",
            { p_id: key.id, p_user_id: key.user_id },
        );
        if (
            error ||
            (data !== "ok" && data !== "key_expired" && data !== "invalid_key")
        )
            throw new Error("Key renewal failed");
        return data;
    },
};
