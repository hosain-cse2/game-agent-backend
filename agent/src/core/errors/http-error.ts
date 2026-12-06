// An expected client error whose status and message are safe to send as they are,
// e.g. 404 for an unknown conversation. Thrown by features, mapped by errorHandler.
export class HttpError extends Error {
    readonly status: number

    constructor(status: number, message: string) {
        super(message)
        this.name = 'HttpError'
        this.status = status
    }
}
