package app.rapier.sync

typealias DropboxOAuth = ProviderOAuth

class DropboxOAuthHttp(exchange: Exchange = UrlExchange()) : ProviderOAuth by ProviderOAuthHttp(OAuthServices.DROPBOX, exchange) {
    companion object {
        val AUTHORIZE_ENDPOINT = OAuthServices.DROPBOX.authorizeEndpoint
        val TOKEN_ENDPOINT = OAuthServices.DROPBOX.tokenEndpoint
        val REVOKE_ENDPOINT = OAuthServices.DROPBOX.revokeEndpoint!!
    }
}
