import Foundation
import Contacts
import AppKit

enum ContactsBridge {
    private static let store = CNContactStore()

    /// macOS's popup the first time; after a no, never a wait for System
    /// Settings, which ran past the request's time limit.
    private static func ensureContactsAccess() async -> Bool {
        _ = try? await store.requestAccess(for: .contacts)
        return CNContactStore.authorizationStatus(for: .contacts) == .authorized
    }

    static func search(params: [String: Any]) async -> Any {
        let query = params["query"] as? String ?? ""

        guard await ensureContactsAccess() else {
            return ["error": MacPermission.contacts.missing]
        }

        let keysToFetch: [CNKeyDescriptor] = [
            CNContactGivenNameKey as CNKeyDescriptor,
            CNContactFamilyNameKey as CNKeyDescriptor,
            CNContactEmailAddressesKey as CNKeyDescriptor,
            CNContactPhoneNumbersKey as CNKeyDescriptor,
            CNContactOrganizationNameKey as CNKeyDescriptor,
            CNContactJobTitleKey as CNKeyDescriptor,
        ]

        let request = CNContactFetchRequest(keysToFetch: keysToFetch)
        if !query.isEmpty {
            request.predicate = CNContact.predicateForContacts(matchingName: query)
        }

        var results: [[String: Any]] = []
        do {
            try store.enumerateContacts(with: request) { contact, stop in
                if results.count >= 50 { stop.pointee = true; return }
                results.append([
                    "name": "\(contact.givenName) \(contact.familyName)".trimmingCharacters(in: .whitespaces),
                    "email": contact.emailAddresses.first?.value as String? ?? "",
                    "phone": contact.phoneNumbers.first?.value.stringValue ?? "",
                    "company": contact.organizationName,
                    "title": contact.jobTitle,
                ])
            }
        } catch {
            return ["error": error.localizedDescription]
        }

        return results
    }
}
