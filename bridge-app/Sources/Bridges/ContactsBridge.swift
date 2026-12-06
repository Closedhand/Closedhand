import Foundation
import Contacts
import AppKit

enum ContactsBridge {
    private static let store = CNContactStore()

    /// Allowed or not, without a popup: macOS asks only when the person turns
    /// Contacts on in the menu (MacPermission.ask), never mid-task.
    private static func ensureContactsAccess() async -> Bool {
        MacPermission.contacts.state == .allowed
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
