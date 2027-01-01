// Blood's Net.local_addrs only lists IPv4. Check every unicast interface
// (including IPv6) without opening a socket or returning the address list.
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#ifdef _WIN32
#include <winsock2.h>
#include <ws2tcpip.h>
#include <iphlpapi.h>
#else
#include <arpa/inet.h>
#include <ifaddrs.h>
#endif

static int matches(const struct sockaddr *item, int family, const uint8_t *ip) {
    if (!item || item->sa_family != family) return 0;
    if (family == AF_INET)
        return !memcmp(ip, &((const struct sockaddr_in *)item)->sin_addr, 4);
    return !memcmp(ip, &((const struct sockaddr_in6 *)item)->sin6_addr, 16);
}

int32_t clawcut_off_host(const uint8_t *address, size_t len) {
    char text[INET6_ADDRSTRLEN] = {0};
    uint8_t ip[16];
    if (!len || len >= sizeof text || memchr(address, 0, len)) return 0;
    memcpy(text, address, len);
    int family = strchr(text, ':') ? AF_INET6 : AF_INET;
    if (inet_pton(family, text, ip) != 1) return 0;
    int found = 0;
#ifdef _WIN32
    ULONG size = 0;
    if (GetAdaptersAddresses(AF_UNSPEC, 0, NULL, NULL, &size) != ERROR_BUFFER_OVERFLOW ||
        !size || size > 16 * 1024 * 1024) return 0;
    IP_ADAPTER_ADDRESSES *list = malloc(size);
    if (!list) return 0;
    if (GetAdaptersAddresses(AF_UNSPEC, 0, NULL, list, &size) == NO_ERROR) {
        for (IP_ADAPTER_ADDRESSES *it = list; it; it = it->Next) {
            for (IP_ADAPTER_UNICAST_ADDRESS *a = it->FirstUnicastAddress; a; a = a->Next) {
                found = 1;
                if (matches(a->Address.lpSockaddr, family, ip)) {
                    free(list);
                    return 0;
                }
            }
        }
    }
    free(list);
#else
    struct ifaddrs *list = NULL;
    if (getifaddrs(&list)) return 0;
    for (struct ifaddrs *it = list; it; it = it->ifa_next) {
        if (!it->ifa_addr) continue;
        if (it->ifa_addr->sa_family == AF_INET || it->ifa_addr->sa_family == AF_INET6) found = 1;
        if (matches(it->ifa_addr, family, ip)) {
            freeifaddrs(list);
            return 0;
        }
    }
    freeifaddrs(list);
#endif
    return found;
}
